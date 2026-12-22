import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

import type { OIBusAttribute, OIBusObjectAttribute } from '../../shared/model/connector/form.model';

import type { CustomTransformer, StandardTransformer } from '../model/transformer.model';
import testData from '../tests/utils/test-data';
import { encryptionService } from './encryption.service';
import { transformerManifestList } from './transformer.service';
import {
  decryptTransformerOptions,
  encryptTransformerOptions,
  filterTransformerOptions,
  findSavedTransformer,
  withoutSecretOptions
} from './transformer-options.utils';

const manifest = (attributes: Array<OIBusAttribute>): OIBusObjectAttribute => ({
  type: 'object',
  key: 'options',
  translationKey: '',
  attributes,
  enablingConditions: [],
  validators: [],
  displayProperties: { visible: true, wrapInBox: false }
});
const secret = (key: string): OIBusAttribute => ({
  type: 'secret',
  key,
  translationKey: key,
  validators: [],
  displayProperties: { row: 0, columns: 4, displayInViewMode: false }
});
const custom = (customManifest: OIBusObjectAttribute, id = 'custom1'): CustomTransformer => ({
  ...(testData.transformers.list[0] as CustomTransformer),
  id,
  customManifest
});

describe('Transformer options utils', () => {
  const transformer = custom(
    manifest([
      secret('token'),
      {
        type: 'array',
        key: 'keys',
        translationKey: '',
        paginate: false,
        numberOfElementPerPage: 20,
        validators: [],
        rootAttribute: manifest([secret('value')])
      }
    ])
  );
  const options = { name: 'name', token: 'my token', keys: [{ value: 'my key' }] };
  const link = (savedOptions: Record<string, unknown>, id = 'link1') => ({ id, transformer, options: savedOptions });

  before(() => {
    encryptionService.init({ securityKey: Buffer.alloc(32, 1).toString('base64'), tokenSecret: '' });
  });

  it('should encrypt the secrets of the options, and decrypt them', () => {
    const saved = encryptTransformerOptions(transformer, options, null);

    assert.strictEqual(saved.name, 'name');
    assert.ok(!JSON.stringify(saved).includes('my '));
    assert.deepStrictEqual(decryptTransformerOptions(transformer, saved), options);
  });

  it('should keep a saved secret left empty for the same transformer only', () => {
    const saved = link(encryptTransformerOptions(transformer, options, null));
    const edited = { name: 'new name', token: '', keys: [{ value: '' }] };

    assert.deepStrictEqual(encryptTransformerOptions(transformer, edited, saved), { ...saved.options, name: 'new name' });
    assert.deepStrictEqual(encryptTransformerOptions(custom(transformer.customManifest, 'custom2'), edited, saved), edited);
    assert.deepStrictEqual(encryptTransformerOptions(transformer, edited, null), edited);
  });

  it('should encrypt a secret which is not a text as one', () => {
    const saved = encryptTransformerOptions(transformer, { token: 1234, keys: [{ value: false }, { value: 0 }, { value: null }] }, null);

    assert.deepStrictEqual(decryptTransformerOptions(transformer, saved), {
      token: '1234',
      keys: [{ value: 'false' }, { value: '0' }, { value: '' }]
    });
    assert.throws(() => encryptTransformerOptions(transformer, { token: { a: 1 } }, null), { message: '"token" must be a text' });
  });

  it('should remove the secrets of the options', () => {
    const expected = { name: 'name', token: '', keys: [{ value: '' }] };

    assert.deepStrictEqual(filterTransformerOptions(transformer, options), expected);
    assert.deepStrictEqual(withoutSecretOptions(link(options)), link(expected));
  });

  it('should leave the options without secret as they are', () => {
    const standard: StandardTransformer = {
      id: 'standard',
      type: 'standard',
      functionName: 'file-to-file',
      inputType: 'file',
      outputType: 'file'
    };
    for (const other of [standard, custom(manifest([])), custom({} as OIBusObjectAttribute)]) {
      assert.strictEqual(encryptTransformerOptions(other, options, null), options);
      assert.strictEqual(decryptTransformerOptions(other, options), options);
      assert.strictEqual(filterTransformerOptions(other, options), options);
    }
  });

  it('should find the saved transformer, or the one a duplicate is copied from', () => {
    const saved = [link({}, 'link1'), link({}, 'link2')];

    assert.strictEqual(findSavedTransformer(saved, 'link2'), saved[1]);
    assert.strictEqual(findSavedTransformer(saved, 'temp_link2'), saved[1]);
    assert.strictEqual(findSavedTransformer(saved, 'link3'), null);
    assert.strictEqual(findSavedTransformer(saved, ''), null);
    assert.strictEqual(findSavedTransformer(undefined, 'link1'), null);
  });

  it('should have no secret option in the standard transformers, whose options are not encrypted', () => {
    const secretKeys = (attribute: OIBusAttribute): Array<string> => {
      switch (attribute.type) {
        case 'object':
          return attribute.attributes.flatMap(secretKeys);
        case 'array':
          return secretKeys(attribute.rootAttribute);
        default:
          return attribute.type === 'secret' || attribute.type === 'proxy' ? [attribute.key] : [];
      }
    };
    for (const { id, settings } of transformerManifestList) {
      assert.deepStrictEqual(secretKeys(settings), [], id);
    }
  });
});

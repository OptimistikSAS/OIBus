import assert from 'node:assert/strict';
import { before, describe, it } from 'node:test';

import type { OIBusCommand } from '../../model/oianalytics-command.model';
import { SECRET_OPTION_MANIFEST, SECRET_OPTION_TRANSFORMER } from '../../tests/utils/transformer-utils';
import { encryptionService } from '../encryption.service';
import { withoutCommandSecrets } from './command-secrets.utils';

const transformer = (options: object, transformerId = SECRET_OPTION_TRANSFORMER.id) => ({ transformerId, options });
const secrets = { name: 'name', token: 'my token' };
const withoutSecrets = { name: 'name', token: '' };

describe('Secrets of the OIAnalytics commands', () => {
  const contentOf = (type: string, commandContent?: unknown, fields: object = {}) =>
    withoutCommandSecrets({ type, ...(commandContent ? { commandContent } : {}), ...fields } as OIBusCommand, [SECRET_OPTION_TRANSFORMER]);

  before(() => {
    encryptionService.init({ securityKey: Buffer.alloc(32, 1).toString('base64'), tokenSecret: '' });
  });

  it('should remove the secret options of the transformers, wherever they are', () => {
    const cases: Array<[string, (options: object) => object]> = [
      ['create-north', options => ({ name: 'north', transformers: [{ id: 'link1', ...transformer(options) }] })],
      ['update-history-query', options => ({ northTransformers: [transformer(options)] })],
      ['create-south', options => ({ items: [{ name: 'item', northTransformers: [transformer(options)] }] })],
      ['test-south-item', options => ({ testingSettings: { history: null, transformer: transformer(options) } })],
      ['test-transformer', options => ({ testingSettings: { transformer: transformer(options) } })]
    ];
    for (const [type, content] of cases) {
      assert.deepStrictEqual(contentOf(type, content(secrets)), content(withoutSecrets), type);
    }
  });

  it('should remove the secret options of a transformer tested on pasted data', () => {
    const { id } = SECRET_OPTION_TRANSFORMER;
    assert.deepStrictEqual(contentOf('test-transformer', { inputData: 'data', options: secrets }, { transformerId: id }), {
      inputData: 'data',
      options: withoutSecrets
    });
    const custom = (options: object) => ({
      command: { type: 'custom', customManifest: SECRET_OPTION_MANIFEST },
      testRequest: { inputData: 'data', options }
    });
    assert.deepStrictEqual(contentOf('test-custom-transformer', custom(secrets)), custom(withoutSecrets));
  });

  it('should remove all the options of a transformer which no longer exists', () => {
    assert.deepStrictEqual(contentOf('create-north', { transformers: [transformer(secrets, 'removed')] }), {
      transformers: [transformer({}, 'removed')]
    });
  });

  it('should change nothing without secret option', () => {
    assert.strictEqual(contentOf('restart-engine'), null);
    assert.strictEqual(contentOf('create-north', { name: 'north', transformers: [transformer(withoutSecrets)] }), null);
  });
});

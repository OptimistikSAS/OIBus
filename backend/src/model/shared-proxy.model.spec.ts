/**
 * Tests for backend/shared/model/connector/proxy.model.ts.
 * That file lives outside `src/` (the `src/**\/*.spec.ts` test glob does not reach it),
 * so its runtime exports are exercised from a co-located spec here instead.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { OIBusAttribute, OIBusProxyAttribute } from '../../shared/model/connector/form.model';
import {
  getApplicableProxyKeys,
  isHttpsProxyUrl,
  isValidProxyUrl,
  PROXY_URL_PATTERN,
  toProxyObjectAttribute,
  withProxyAsObject
} from '../../shared/model/connector/proxy.model';

const proxyAttribute: OIBusProxyAttribute = {
  type: 'proxy',
  key: 'proxy',
  translationKey: 'configuration.oibus.manifest.proxy.title',
  validators: [{ type: 'REQUIRED', arguments: [] }],
  displayProperties: { visible: true, wrapInBox: true }
};

describe('proxy model', () => {
  it('should tell the proxies OIBus connects to with TLS', () => {
    assert.ok(isHttpsProxyUrl('https://proxy:3128'));
    assert.ok(isHttpsProxyUrl('HTTPS://proxy:3128'));
    assert.ok(!isHttpsProxyUrl('http://proxy:3128'));
    assert.ok(!isHttpsProxyUrl(null));
    assert.ok(!isHttpsProxyUrl(undefined));
  });

  it('should accept the http:// and https:// URLs only', () => {
    const pattern = new RegExp(PROXY_URL_PATTERN);
    assert.ok(pattern.test('http://proxy:3128'));
    assert.ok(pattern.test('HTTPS://proxy:3128'));
    assert.ok(!pattern.test('proxy:3128'));
    assert.ok(!pattern.test('socks5://proxy:1080'));
    assert.ok(pattern.test('Https://proxy:3128'));
    assert.ok(!pattern.test('http://'));
    assert.ok(isValidProxyUrl('hTTp://proxy'));
    assert.ok(!isValidProxyUrl('proxy:3128'));
    assert.ok(!isValidProxyUrl(null));
  });

  it('should tell the settings of the proxy that apply', () => {
    assert.deepStrictEqual([...getApplicableProxyKeys(null)], ['enabled']);
    assert.deepStrictEqual([...getApplicableProxyKeys({ enabled: false, url: 'https://proxy' })], ['enabled']);
    assert.deepStrictEqual(
      [...getApplicableProxyKeys({ enabled: true, url: 'http://proxy', certificateValidation: 'trusted' })],
      ['enabled', 'url', 'username', 'password']
    );
    assert.deepStrictEqual(
      [...getApplicableProxyKeys({ enabled: true, url: 'https://proxy', certificateValidation: 'standard' })],
      ['enabled', 'url', 'username', 'password', 'certificateValidation']
    );
    assert.deepStrictEqual(
      [...getApplicableProxyKeys({ enabled: true, url: 'https://proxy', certificateValidation: 'trusted' })],
      ['enabled', 'url', 'username', 'password', 'certificateValidation', 'trustedCertificateId']
    );
  });

  it('should describe the settings of a proxy as an object attribute', () => {
    const object = toProxyObjectAttribute(proxyAttribute);

    assert.strictEqual(object.type, 'object');
    assert.strictEqual(object.key, 'proxy');
    assert.strictEqual(object.translationKey, proxyAttribute.translationKey);
    assert.strictEqual(object.validators, proxyAttribute.validators);
    assert.deepStrictEqual(object.enablingConditions, []);
    assert.deepStrictEqual(
      object.attributes.map(attribute => [attribute.key, attribute.type]),
      [
        ['enabled', 'boolean'],
        ['url', 'string'],
        ['username', 'string'],
        ['password', 'secret'],
        ['certificateValidation', 'string-select'],
        ['trustedCertificateId', 'certificate']
      ]
    );
    const trustedCertificate = object.attributes.find(attribute => attribute.key === 'trustedCertificateId');
    assert.strictEqual(trustedCertificate?.type === 'certificate' && trustedCertificate.purpose, 'trust');
  });

  it('should give a proxy as its object attribute, and the other attributes as they are', () => {
    assert.deepStrictEqual(withProxyAsObject(proxyAttribute), toProxyObjectAttribute(proxyAttribute));
    const other: OIBusAttribute = {
      type: 'string',
      key: 'host',
      translationKey: '',
      defaultValue: null,
      validators: [],
      displayProperties: { row: 0, columns: 4, displayInViewMode: true }
    };
    assert.strictEqual(withProxyAsObject(other), other);
  });
});

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { before, beforeEach, describe, it } from 'node:test';

import EncryptionServiceMock from '../../tests/__mocks__/service/encryption-service.mock';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type * as SigningKeyUtils from './oianalytics-signing-key.utils';

const nodeRequire = require;

/** A public key and an assertion signed with its private key, also checked by the tests of OIAnalytics */
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAEZPjnjbQq01QycSi0FMWRd5SbrSzi
vn42p6Hn0khq6Wuro1YTqnGw2aAuEyUCWG9t4ky33LDwZdKwYtKIFc855g==
-----END PUBLIC KEY-----
`;
const FINGERPRINT = '3b4de2c91d8866884473ad0d6720c5d5b783768bf2b67da007da3d5a1b72a3cc';
const ASSERTION =
  'eyJhbGciOiJFUzI1NiIsInR5cCI6Im9pYnVzLXRva2VuLXJlcXVlc3Qrand0Iiwia2lkIjoiM2I0ZGUyYzkxZDg4NjY4ODQ0NzNhZDBkNjcyMGM1ZDViNzgzNzY4YmYyYjY3ZGEwMDdkYTNkNWExYjcyYTNjYyJ9' +
  '.eyJjaGFsbGVuZ2UiOiJjaGFsbGVuZ2UiLCJwdWJsaWNLZXkiOiJwdWJsaWMgY2lwaGVyIGtleSJ9' +
  '.jws7wmdcyxOx9QMGwBtlwuqmUQCFzEckjieNi_ZPT11jCutVAbOEM039WDBJuHPdaDHz7w3gADD8IqfIA1_n9w';

const decode = (part: string): unknown => JSON.parse(Buffer.from(part, 'base64url').toString());

const verify = (assertion: string, publicKey: string): boolean => {
  const [header, payload, signature] = assertion.split('.');
  return crypto.verify(
    'sha256',
    Buffer.from(`${header}.${payload}`),
    { key: publicKey, dsaEncoding: 'ieee-p1363' },
    Buffer.from(signature, 'base64url')
  );
};

describe('OIAnalytics signing key', () => {
  const encryptionExports = { encryptionService: new EncryptionServiceMock() };
  let utils: typeof SigningKeyUtils;

  before(() => {
    mockModule(nodeRequire, '../encryption.service', encryptionExports);
    utils = reloadModule<typeof SigningKeyUtils>(nodeRequire, './oianalytics-signing-key.utils');
  });

  beforeEach(() => {
    encryptionExports.encryptionService = new EncryptionServiceMock();
  });

  it('should compute the fingerprint OIAnalytics computes', () => {
    assert.strictEqual(utils.getKeyFingerprint(PUBLIC_KEY), FINGERPRINT);
  });

  it('should sign the challenge and the public cipher key', async () => {
    const { publicKey, privateKey } = await utils.generateSigningKeys();
    assert.strictEqual(crypto.createPublicKey(publicKey).asymmetricKeyDetails?.namedCurve, 'prime256v1');
    // the private key is only returned encrypted
    assert.deepStrictEqual(encryptionExports.encryptionService.encryptText.mock.calls[0].arguments, [privateKey]);

    const registration = {
      ...testData.oIAnalytics.registration.completed,
      publicSigningKey: publicKey,
      privateSigningKey: privateKey,
      publicCipherKey: 'public cipher key'
    };
    const assertion = utils.createTokenAssertion(registration, 'challenge');

    const [header, payload] = assertion.split('.');
    assert.deepStrictEqual(decode(header), { alg: 'ES256', typ: 'oibus-token-request+jwt', kid: utils.getKeyFingerprint(publicKey) });
    assert.strictEqual(payload, ASSERTION.split('.')[1]);
    assert.ok(verify(assertion, publicKey));
    assert.ok(!verify(assertion, PUBLIC_KEY));
  });

  it('should create the assertions OIAnalytics accepts', () => {
    assert.deepStrictEqual(decode(ASSERTION.split('.')[0]), { alg: 'ES256', typ: 'oibus-token-request+jwt', kid: FINGERPRINT });
    assert.ok(verify(ASSERTION, PUBLIC_KEY));
  });
});

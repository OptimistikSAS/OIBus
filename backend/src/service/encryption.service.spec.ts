import 'reflect-metadata';

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import os from 'node:os';
import { inspect } from 'node:util';
import { MessageChannel, receiveMessageOnPort } from 'node:worker_threads';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';

import * as x509 from '@peculiar/x509';
import { DateTime } from 'luxon';

import type {
  OIBusArrayAttribute,
  OIBusEnablingCondition,
  OIBusObjectAttribute,
  OIBusSecretAttribute,
  OIBusStringAttribute
} from '../../shared/model/connector/form.model';

import { OIBusValidationError } from '../model/types';
import testData from '../tests/utils/test-data';
import EncryptionService, { type EncryptionKeys } from './encryption.service';
import { northManifestList } from './north-manifests';
import { southManifestList } from './south-manifests';

const encryptionService = new EncryptionService();

const securityKey = Buffer.from('0123456789abcdef0123456789abcdef');
const tokenSecret = Buffer.from('fedcba9876543210fedcba9876543210');
const cryptoSettings = {
  securityKey: securityKey.toString('base64'),
  tokenSecret: tokenSecret.toString('base64')
};

const manifest: OIBusObjectAttribute = {
  type: 'object',
  enablingConditions: [] as Array<OIBusEnablingCondition>,
  attributes: [
    {
      key: 'field1',
      type: 'string',
      translationKey: 'Field 1'
    } as OIBusStringAttribute,
    {
      key: 'field2',
      type: 'secret',
      translationKey: 'Field 2'
    } as OIBusSecretAttribute,
    {
      key: 'field3',
      type: 'string',
      translationKey: 'Field 3'
    } as OIBusStringAttribute,
    {
      key: 'field4',
      type: 'array',
      translationKey: 'Field 4',
      paginate: false,
      numberOfElementPerPage: 0,
      rootAttribute: {
        type: 'object',
        enablingConditions: [] as Array<OIBusEnablingCondition>,
        attributes: [
          {
            key: 'fieldArray1',
            type: 'string',
            translationKey: 'Field array 1'
          } as OIBusStringAttribute,
          {
            key: 'fieldArray2',
            type: 'secret',
            translationKey: 'Field array 2'
          } as OIBusSecretAttribute,
          {
            key: 'fieldArray3',
            type: 'secret',
            translationKey: 'Field array 3'
          } as OIBusSecretAttribute
        ]
      } as OIBusObjectAttribute
    } as OIBusArrayAttribute,
    {
      key: 'field5',
      type: 'object',
      enablingConditions: [] as Array<OIBusEnablingCondition>,
      translationKey: 'Field 5',
      attributes: [
        {
          key: 'fieldGroup1',
          type: 'string',
          translationKey: 'Field group 1'
        } as OIBusStringAttribute,
        {
          key: 'fieldGroup2',
          type: 'secret',
          translationKey: 'Field group 2'
        } as OIBusSecretAttribute
      ]
    } as OIBusObjectAttribute
  ]
} as OIBusObjectAttribute;

// Settings matching the manifest above, with all their secrets set
const secretSettings = {
  field1: 'not a secret',
  field2: 'secret',
  field3: 'not a secret',
  field4: [
    { fieldArray1: 'not an array secret', fieldArray2: 'an array secret' },
    { fieldArray1: 'not an array secret', fieldArray2: 'another array secret' }
  ],
  field5: {
    fieldGroup1: 'not a group secret',
    fieldGroup2: 'a group secret'
  }
};
// The same settings once their secrets went through a cipher returning 'encrypted secret'
const encryptedSettings = {
  field1: 'not a secret',
  field2: 'encrypted secret',
  field3: 'not a secret',
  field4: [
    { fieldArray1: 'not an array secret', fieldArray2: 'encrypted secret', fieldArray3: '' },
    { fieldArray1: 'not an array secret', fieldArray2: 'encrypted secret', fieldArray3: '' }
  ],
  field5: {
    fieldGroup1: 'not a group secret',
    fieldGroup2: 'encrypted secret'
  }
};

describe('Encryption Service', () => {
  let privateDecryptMock: ReturnType<typeof mock.fn>;

  beforeEach(() => {
    encryptionService.init(cryptoSettings);
    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });
    privateDecryptMock = mock.method(crypto, 'privateDecrypt', () => Buffer.from(''));
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  it('should give the secret signing the tokens', () => {
    assert.ok(encryptionService.getTokenSecret().equals(crypto.createSecretKey(tokenSecret)));
  });

  it('should not keep the settings read in crypto.db as they are, nor write its keys in a log or a JSON', () => {
    const texts = [inspect(encryptionService, { depth: null, showHidden: true }), JSON.stringify(encryptionService)];
    for (const secret of [
      cryptoSettings.securityKey,
      cryptoSettings.tokenSecret,
      securityKey.toString('hex'),
      tokenSecret.toString('hex')
    ]) {
      assert.ok(texts.every(text => !text.includes(secret)));
    }
  });

  it('should give its keys to the service of another thread', async () => {
    const encryptedText = encryptionService.encryptText('text to encrypt');
    const { port1, port2 } = new MessageChannel();
    try {
      port1.postMessage(encryptionService.keys);
      const { message } = receiveMessageOnPort(port2) as { message: EncryptionKeys };
      const otherService = new EncryptionService();
      otherService.initWithKeys(message);
      assert.strictEqual(otherService.decryptText(encryptedText), 'text to encrypt');
      assert.ok(otherService.getTokenSecret().equals(crypto.createSecretKey(tokenSecret)));
    } finally {
      port1.close();
    }
  });

  it('should not give the secret signing the tokens when not initialized', () => {
    encryptionService['initialized'] = false;
    assert.throws(() => encryptionService.getTokenSecret(), { message: 'EncryptionService not initialized' });
  });

  it('should encrypt a text with AES-256-GCM and a random nonce', () => {
    const encryptedText = encryptionService.encryptText('text to encrypt');
    const otherEncryptedText = encryptionService.encryptText('text to encrypt');

    // nonce (12 bytes) | ciphertext (as long as the text) | authentication tag (16 bytes)
    assert.strictEqual(Buffer.from(encryptedText, 'base64').length, 12 + 'text to encrypt'.length + 16);
    assert.notStrictEqual(encryptedText, otherEncryptedText);
    assert.strictEqual(encryptionService.decryptText(encryptedText), 'text to encrypt');
    assert.strictEqual(encryptionService.decryptText(otherEncryptedText), 'text to encrypt');
  });

  it('should encrypt with a key derived from the stored key, not the stored key itself', () => {
    const data = Buffer.from(encryptionService.encryptText('text to encrypt'), 'base64');
    const decipher = crypto.createDecipheriv('aes-256-gcm', securityKey, data.subarray(0, 12));
    decipher.setAuthTag(data.subarray(data.length - 16));
    decipher.update(data.subarray(12, data.length - 16));

    assert.throws(() => decipher.final(), { message: 'Unsupported state or unable to authenticate data' });
  });

  it('should properly encrypt and decrypt empty input', () => {
    assert.strictEqual(encryptionService.encryptText(''), '');
    assert.strictEqual(encryptionService.encryptText(null), '');
    assert.strictEqual(encryptionService.decryptText(''), '');
    assert.strictEqual(encryptionService.decryptText(undefined), '');
  });

  it('should throw error on encrypt when class is not initialized', () => {
    encryptionService['initialized'] = false;
    assert.throws(() => encryptionService.encryptText('test'), { message: 'EncryptionService not initialized' });
  });

  it('should refuse to decrypt an altered text', () => {
    const data = Buffer.from(encryptionService.encryptText('text to encrypt'), 'base64');
    data[14] ^= 1;

    assert.throws(() => encryptionService.decryptText(data.toString('base64')), {
      message: 'Unsupported state or unable to authenticate data'
    });
  });

  it('should refuse to decrypt a text too short to hold a nonce and a tag', () => {
    assert.throws(() => encryptionService.decryptText(Buffer.alloc(27).toString('base64')), {
      message: 'Invalid encrypted text'
    });
  });

  it('should refuse to decrypt a text not encrypted with its key', () => {
    const cipher = crypto.createCipheriv('aes-256-cbc', securityKey, Buffer.alloc(16));
    const otherText = cipher.update('a secret encrypted before OIBus 4.0', 'utf8', 'base64') + cipher.final('base64');

    assert.throws(() => encryptionService.decryptText(otherText), { message: 'Unsupported state or unable to authenticate data' });
  });

  it('should throw error on decrypt when class is not initialized', () => {
    encryptionService['initialized'] = false;
    assert.throws(() => encryptionService.decryptText('test'), { message: 'EncryptionService not initialized' });
  });

  it('should properly encrypt connector secrets', async () => {
    const previousSettings = { field1: 'not a secret', field2: 'secret', field3: 'not a secret' };
    mock.method(encryptionService, 'encryptText', () => 'encrypted secret');

    assert.deepStrictEqual(
      encryptionService.encryptConnectorSecrets<Record<string, unknown>>(secretSettings, previousSettings, manifest),
      encryptedSettings
    );
  });

  it('should properly encrypt connector secrets when no secret provided', async () => {
    mock.method(encryptionService, 'encryptText', () => 'encrypted secret');

    assert.deepStrictEqual(encryptionService.encryptConnectorSecrets(secretSettings, null, manifest), encryptedSettings);
  });

  it('should properly keep existing and encrypted connector secrets', async () => {
    const newSettings = {
      field1: 'not a secret',
      field2: '',
      field3: 'not a secret',
      field4: [
        { fieldArray1: 'not an array secret', fieldArray2: 'an array secret', fieldArray3: null },
        { fieldArray1: 'not an array secret', fieldArray2: 'another array secret' }
      ],
      field5: {
        fieldGroup1: 'not a group secret',
        fieldGroup2: ''
      }
    };
    const previousSettings = {
      field1: 'not a secret',
      field2: 'encrypted secret',
      field3: 'not a secret',
      field4: [
        { fieldArray1: 'not an array secret', fieldArray2: 'encrypted secret' },
        { fieldArray1: 'not an array secret', fieldArray2: 'encrypted secret' }
      ],
      field5: {
        fieldGroup1: 'not a group secret',
        fieldGroup2: 'a group secret'
      }
    };
    mock.method(encryptionService, 'encryptText', () => 'encrypted secret');

    assert.deepStrictEqual(encryptionService.encryptConnectorSecrets<Record<string, unknown>>(newSettings, previousSettings, manifest), {
      ...encryptedSettings,
      field5: { fieldGroup1: 'not a group secret', fieldGroup2: 'a group secret' }
    });
  });

  describe('secret left empty, with another server', () => {
    const restManifest = northManifestList.find(element => element.id === 'rest')!.settings;
    const settings = {
      host: 'https://server:8443/api',
      authentication: { type: 'basic', username: 'user', password: '' },
      proxy: { enabled: true, url: 'http://proxy:3128', username: 'user', password: '' }
    };
    const saved = {
      ...settings,
      authentication: { ...settings.authentication, password: 'saved password' },
      proxy: { ...settings.proxy, password: 'saved proxy password' }
    };
    const encrypt = (command: object) =>
      encryptionService.encryptConnectorSecrets<Record<string, unknown>>(command as Record<string, unknown>, saved, restManifest);
    const enterAgain = new OIBusValidationError(
      'Enter "password" again: the saved one is only kept for the server it was saved for, with the same encryption'
    );

    it('should keep it for the same server', () => {
      const result = encrypt({ ...settings, host: 'HTTPS://Server:8443/other' });
      assert.strictEqual((result.authentication as { password: string }).password, 'saved password');
      assert.strictEqual((result.proxy as { password: string }).password, 'saved proxy password');
    });

    it('should require it again for another server, and accept the one entered', () => {
      mock.method(encryptionService, 'encryptText', () => 'encrypted secret');
      assert.throws(() => encrypt({ ...settings, host: 'https://other:8443/api' }), enterAgain);

      const result = encrypt({
        ...settings,
        host: 'https://other:8443/api',
        authentication: { ...settings.authentication, password: 'entered' }
      });
      assert.strictEqual((result.authentication as { password: string }).password, 'encrypted secret');
      // The proxy is the same one
      assert.strictEqual((result.proxy as { password: string }).password, 'saved proxy password');
    });

    it('should drop it when the settings do not use it', () => {
      const result = encrypt({ ...settings, host: 'https://other', authentication: { type: 'none' } });
      assert.strictEqual((result.authentication as { password: string }).password, '');
    });

    it('should require the password of a proxy again for another proxy, unless it is not used', () => {
      assert.throws(() => encrypt({ ...settings, proxy: { ...settings.proxy, url: 'http://other:3128' } }), enterAgain);

      const result = encrypt({ ...settings, proxy: { enabled: false, url: 'http://other:3128' } });
      assert.strictEqual((result.proxy as { password: string }).password, '');
      // Sent to the same server, without the proxy
      assert.strictEqual((result.authentication as { password: string }).password, 'saved password');
    });

    it('should drop the password of a proxy or of a server replaced by one without authentication', () => {
      const proxyResult = encrypt({ ...settings, proxy: { enabled: true, url: 'http://other:3128', username: '', password: '' } });
      assert.strictEqual((proxyResult.proxy as { password: string }).password, '');

      const encryptSouth = (type: string, command: object, savedSettings: object) =>
        encryptionService.encryptConnectorSecrets<object>(
          command,
          savedSettings,
          southManifestList.find(element => element.id === type)!.settings
        );
      const share = { inputFolder: '\\\\serverA\\share', username: 'user', password: 'saved', domain: '' };
      assert.deepStrictEqual(
        encryptSouth('folder-scanner', { ...share, inputFolder: '\\\\serverB\\share', username: '', password: '' }, share),
        {
          inputFolder: '\\\\serverB\\share',
          username: '',
          password: '',
          domain: ''
        }
      );
      assert.throws(() => encryptSouth('folder-scanner', { ...share, inputFolder: '\\\\serverB\\share', password: '' }, share), enterAgain);
    });

    it('should require it again once the connection is no longer encrypted', () => {
      const mssqlManifest = southManifestList.find(element => element.id === 'mssql')!.settings;
      const connection = { host: 'server', port: 1433, encryption: true, username: 'user', password: 'saved' };
      const encryptMssql = (changes: object) =>
        encryptionService.encryptConnectorSecrets<{ connectionSettings: { password: string } }>(
          { connectionSettings: { ...connection, password: '', ...changes } },
          { connectionSettings: connection },
          mssqlManifest
        );
      assert.strictEqual(encryptMssql({}).connectionSettings.password, 'saved');
      assert.throws(() => encryptMssql({ encryption: false }), enterAgain);
    });

    it('should apply to the settings of an array', () => {
      const arrayManifest = {
        ...manifest,
        attributes: [{ key: 'host', type: 'string', translationKey: '' } as OIBusStringAttribute, manifest.attributes[3]]
      };
      const row = { fieldArray1: '', fieldArray2: 'saved', fieldArray3: '' };
      assert.throws(
        () =>
          encryptionService.encryptConnectorSecrets<Record<string, unknown>>(
            { host: 'b', field4: [{ ...row, fieldArray2: '' }] },
            { host: 'a', field4: [row] },
            arrayManifest
          ),
        /Enter "fieldArray2" again/
      );
    });
  });

  it('should properly decrypt connector secrets', async () => {
    mock.method(encryptionService, 'decryptText', () => 'encrypted secret');

    assert.deepStrictEqual(encryptionService.decryptConnectorSecrets(secretSettings, manifest), encryptedSettings);
  });

  it('should properly filter out secret', () => {
    const settings = { ...secretSettings, field2: 'encrypted secret' };

    assert.deepStrictEqual(encryptionService.filterSecrets(settings, manifest), {
      field1: 'not a secret',
      field2: '',
      field3: 'not a secret',
      field4: [
        { fieldArray1: 'not an array secret', fieldArray2: '', fieldArray3: '' },
        { fieldArray1: 'not an array secret', fieldArray2: '', fieldArray3: '' }
      ],
      field5: {
        fieldGroup1: 'not a group secret',
        fieldGroup2: ''
      }
    });
  });

  describe('proxy password', () => {
    const proxyManifest: OIBusObjectAttribute = {
      ...manifest,
      attributes: [
        { type: 'proxy', key: 'proxy', translationKey: '', validators: [], displayProperties: { visible: true, wrapInBox: true } }
      ]
    };
    const proxy = { enabled: true, url: 'http://proxy:3128', username: 'user', password: 'password' };

    it('should encrypt the password of a proxy, or keep the one encrypted when left empty', () => {
      mock.method(encryptionService, 'encryptText', () => 'encrypted secret');

      assert.deepStrictEqual(encryptionService.encryptConnectorSecrets({ proxy }, null, proxyManifest), {
        proxy: { ...proxy, password: 'encrypted secret' }
      });
      assert.deepStrictEqual(
        encryptionService.encryptConnectorSecrets(
          { proxy: { ...proxy, password: '' } },
          { proxy: { ...proxy, password: 'previous encrypted secret' } },
          proxyManifest
        ),
        { proxy: { ...proxy, password: 'previous encrypted secret' } }
      );
    });

    it('should decrypt and filter out the password of a proxy', () => {
      mock.method(encryptionService, 'decryptText', () => 'decrypted secret');
      privateDecryptMock.mock.mockImplementation(() => Buffer.from('decrypted secret'));

      assert.deepStrictEqual(encryptionService.decryptConnectorSecrets({ proxy }, proxyManifest), {
        proxy: { ...proxy, password: 'decrypted secret' }
      });
      assert.deepStrictEqual(encryptionService.filterSecrets({ proxy }, proxyManifest), { proxy: { ...proxy, password: '' } });
      assert.deepStrictEqual(encryptionService.decryptSecretsWithPrivateKey({ proxy }, proxyManifest, ['private key']), {
        proxy: { ...proxy, password: 'decrypted secret' }
      });
    });

    it('should leave a proxy not set as it is', () => {
      assert.deepStrictEqual(encryptionService.filterSecrets({ proxy: null }, proxyManifest), { proxy: null });
    });
  });

  it('should properly decrypt connector secrets with private key', async () => {
    privateDecryptMock.mock.mockImplementation(() => Buffer.from('encrypted secret'));

    assert.deepStrictEqual(encryptionService.decryptSecretsWithPrivateKey(secretSettings, manifest, ['private key']), encryptedSettings);
  });

  it('should decrypt a text with the previous private key when the current one fails', () => {
    privateDecryptMock.mock.mockImplementation((options: { key: string }) => {
      if (options.key === 'current key') throw new Error('oaep decoding error');
      return Buffer.from('secret');
    });

    assert.strictEqual(encryptionService.decryptTextWithPrivateKey('encrypted', ['current key', 'previous key']), 'secret');
    assert.deepStrictEqual(
      privateDecryptMock.mock.calls.map(call => (call.arguments[0] as { key: string }).key),
      ['current key', 'previous key']
    );
  });

  it('should throw the last error when no private key decrypts the text', () => {
    privateDecryptMock.mock.mockImplementation((options: { key: string }) => {
      throw new Error(`cannot decrypt with ${options.key}`);
    });

    assert.throws(() => encryptionService.decryptTextWithPrivateKey('encrypted', ['current key', 'previous key']), {
      message: 'cannot decrypt with previous key'
    });
    assert.throws(() => encryptionService.decryptTextWithPrivateKey('encrypted', []), { message: 'No private key to decrypt the text' });
  });

  it('should decrypt a secret encrypted with an AES key wrapped with the public key of OIBus', () => {
    const key = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update('-----BEGIN PRIVATE KEY-----', 'utf8'), cipher.final(), cipher.getAuthTag()]);
    privateDecryptMock.mock.mockImplementation(() => key);
    const secret = {
      encryptedKey: Buffer.from('wrapped key').toString('base64'),
      iv: iv.toString('base64'),
      ciphertext: ciphertext.toString('base64')
    };

    assert.strictEqual(encryptionService.decryptSecretWithPrivateKey(secret, ['private key']), '-----BEGIN PRIVATE KEY-----');
    assert.deepStrictEqual(privateDecryptMock.mock.calls[0].arguments[1], Buffer.from('wrapped key'));
  });

  it('should decrypt a secret whose AES key was wrapped with the previous public key of OIBus', () => {
    const key = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update('secret', 'utf8'), cipher.final(), cipher.getAuthTag()]);
    privateDecryptMock.mock.mockImplementation((options: { key: string }) => {
      if (options.key === 'current key') throw new Error('oaep decoding error');
      return key;
    });

    assert.strictEqual(
      encryptionService.decryptSecretWithPrivateKey(
        { encryptedKey: '', iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64') },
        ['current key', 'previous key']
      ),
      'secret'
    );
    assert.deepStrictEqual(
      privateDecryptMock.mock.calls.map(call => (call.arguments[0] as { key: string }).key),
      ['current key', 'previous key']
    );
  });

  it('should not decrypt an altered secret', () => {
    const key = crypto.randomBytes(32);
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ciphertext = Buffer.concat([cipher.update('secret', 'utf8'), cipher.final(), cipher.getAuthTag()]);
    ciphertext[0] ^= 1;
    privateDecryptMock.mock.mockImplementation(() => key);

    assert.throws(() =>
      encryptionService.decryptSecretWithPrivateKey(
        { encryptedKey: '', iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64') },
        ['private key']
      )
    );
  });

  it('should not decrypt a secret whose key or initialization vector has a wrong size', () => {
    privateDecryptMock.mock.mockImplementation(() => crypto.randomBytes(16));

    assert.throws(
      () =>
        encryptionService.decryptSecretWithPrivateKey(
          { encryptedKey: '', iv: crypto.randomBytes(12).toString('base64'), ciphertext: crypto.randomBytes(32).toString('base64') },
          ['private key']
        ),
      { message: 'Invalid encrypted secret' }
    );
  });

  it('should generate a self-signed certificate with its RSA key pair', async () => {
    const result = await encryptionService.generateSelfSignedCertificate({
      commonName: 'Test CN',
      countryName: 'FR',
      stateOrProvinceName: 'Savoie',
      localityName: 'Chambery',
      organizationName: 'Test Org',
      keySize: 2048,
      daysBeforeExpiry: 365
    });

    // the PEM formats of the keys stored: PKCS#1 for the private key, SPKI for the public key
    assert.match(result.private, /^-----BEGIN RSA PRIVATE KEY-----/);
    assert.match(result.public, /^-----BEGIN PUBLIC KEY-----/);
    const certificate = new crypto.X509Certificate(result.cert);
    assert.strictEqual(certificate.publicKey.asymmetricKeyDetails?.modulusLength, 2048);
    assert.ok(certificate.checkPrivateKey(crypto.createPrivateKey(result.private)));
    assert.strictEqual(certificate.publicKey.export({ type: 'spki', format: 'pem' }), result.public);
    // self-signed
    assert.ok(certificate.verify(certificate.publicKey));
    assert.strictEqual(certificate.subject, 'CN=Test CN\nC=FR\nST=Savoie\nL=Chambery\nO=Test Org');
    assert.strictEqual(certificate.issuer, certificate.subject);
    assert.strictEqual(certificate.ca, false);
    assert.strictEqual(
      certificate.subjectAltName,
      `URI:urn:${os.hostname()}:OIBus, DNS:${os.hostname()}, DNS:localhost, IP Address:127.0.0.1, IP Address:0:0:0:0:0:0:0:1`
    );
    assert.deepStrictEqual(certificate.keyUsage, ['1.3.6.1.5.5.7.3.1', '1.3.6.1.5.5.7.3.2']);
    // the key usages of the self-signed application certificates of OPC UA
    assert.strictEqual(
      new x509.X509Certificate(result.cert).getExtension(x509.KeyUsagesExtension)!.usages,
      x509.KeyUsageFlags.keyCertSign |
        x509.KeyUsageFlags.digitalSignature |
        x509.KeyUsageFlags.nonRepudiation |
        x509.KeyUsageFlags.keyEncipherment |
        x509.KeyUsageFlags.dataEncipherment
    );
    const now = DateTime.fromISO(testData.constants.dates.FAKE_NOW).set({ millisecond: 0 });
    assert.strictEqual(certificate.validFromDate.toISOString(), now.toUTC().toISO());
    assert.strictEqual(certificate.validToDate.toISOString(), now.plus({ days: 365 }).toUTC().toISO());
  });

  for (const [keySize, curve, hash] of [
    [256, 'prime256v1', 'SHA-256'],
    [384, 'secp384r1', 'SHA-384']
  ] as const) {
    it(`should generate a self-signed certificate with its EC P-${keySize} key pair`, async () => {
      const result = await encryptionService.generateSelfSignedCertificate({
        commonName: 'Test CN',
        countryName: 'FR',
        stateOrProvinceName: 'Savoie',
        localityName: 'Chambery',
        organizationName: 'Test Org',
        keyType: 'ec',
        keySize,
        daysBeforeExpiry: 365
      });

      // PKCS#8 for the private key, which PKCS#1 cannot hold
      assert.match(result.private, /^-----BEGIN PRIVATE KEY-----/);
      const certificate = new crypto.X509Certificate(result.cert);
      assert.strictEqual(certificate.publicKey.asymmetricKeyType, 'ec');
      assert.strictEqual(certificate.publicKey.asymmetricKeyDetails?.namedCurve, curve);
      assert.ok(certificate.checkPrivateKey(crypto.createPrivateKey(result.private)));
      assert.strictEqual(certificate.publicKey.export({ type: 'spki', format: 'pem' }), result.public);
      assert.ok(certificate.verify(certificate.publicKey));
      const parsed = new x509.X509Certificate(result.cert);
      // signed with the hash of the size of the curve
      assert.deepStrictEqual(parsed.signatureAlgorithm, { name: 'ECDSA', hash: { name: hash } });
      // an EC key only signs
      assert.strictEqual(
        parsed.getExtension(x509.KeyUsagesExtension)!.usages,
        x509.KeyUsageFlags.digitalSignature | x509.KeyUsageFlags.nonRepudiation
      );
    });
  }

  it('should encode the non-ASCII attributes of the subject as valid UTF8String', async () => {
    const result = await encryptionService.generateSelfSignedCertificate({
      commonName: 'Test CN',
      countryName: 'FR',
      stateOrProvinceName: 'Savoie',
      localityName: 'Chambéry',
      organizationName: 'Test Org',
      keySize: 2048,
      daysBeforeExpiry: 365
    });

    const certificate = new crypto.X509Certificate(result.cert);
    assert.strictEqual(certificate.subject, 'CN=Test CN\nC=FR\nST=Savoie\nL=Chambéry\nO=Test Org');
    // UTF8String (tag 0x0c) of the UTF-8 bytes, instead of a PrintableString (0x13) of the Latin-1 ones
    const utf8Locality = Buffer.from('Chambéry', 'utf8');
    assert.ok(certificate.raw.includes(Buffer.concat([Buffer.from([0x0c, utf8Locality.length]), utf8Locality])));
    assert.ok(!certificate.raw.includes(Buffer.from('Chamb\xe9ry', 'latin1')));
    // the country stays a PrintableString
    assert.ok(certificate.raw.includes(Buffer.from([0x13, 0x02, 0x46, 0x52])));
  });

  it('should leave the empty attributes out of the subject', async () => {
    const result = await encryptionService.generateSelfSignedCertificate({
      commonName: 'Test CN',
      countryName: 'FR',
      stateOrProvinceName: '',
      localityName: '',
      organizationName: '',
      keySize: 2048,
      daysBeforeExpiry: 365
    });

    const certificate = new crypto.X509Certificate(result.cert);
    assert.strictEqual(certificate.subject, 'CN=Test CN\nC=FR');
    assert.strictEqual(certificate.issuer, 'CN=Test CN\nC=FR');
  });
});

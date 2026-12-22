import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import type { OIBusAttribute, OIBusEnablingCondition, OIBusObjectAttribute } from '../../shared/model/connector/form.model';

import { OIBusValidationError } from '../model/types';
import { northManifestList } from './north-manifests';
import { southManifestList } from './south-manifests';
import {
  isApplicable,
  isSecretUsed,
  keepSavedSecret,
  keepSavedSecretOfUrl,
  matchSavedRows,
  sendsSecretsElsewhere,
  toSecretText
} from './stored-secret.utils';

const manifestOf = (attributes: Array<Partial<OIBusAttribute>>, enablingConditions: Array<OIBusEnablingCondition> = []) =>
  ({ type: 'object', key: 'settings', attributes, enablingConditions }) as OIBusObjectAttribute;

const withString = (key: string) => manifestOf([{ type: 'string', key }]);

describe('Stored secrets', () => {
  it('should tell another server from another way to write or use the same one', () => {
    const cases: Array<[string, unknown, unknown, boolean]> = [
      ['host', 'server', 'server', false],
      ['host', ' SERVER ', 'server', false],
      ['host', 'other', 'server', true],
      ['host', 'other', null, true],
      ['host', '', 'server', false],
      ['host', undefined, 'server', false],
      ['host', 'https://server/a', 'https://server:443/b', false],
      ['host', 'http://server', 'https://server', true],
      ['host', 'https://server@other', 'https://server', true],
      ['host', 'http://[invalid', 'http://[invalid', false],
      ['port', 22, 22, false],
      ['port', 2222, 22, true],
      ['url', 'opc.tcp://server:4840/a', 'opc.tcp://server:4840/b', false],
      ['url', 'opc.tcp://server:4841', 'opc.tcp://server:4840', true],
      ['connectionString', 'mongodb://server/?a=1', 'mongodb://server/?a=2', true],
      ['connectionString', 'Driver=x;Server=A', 'Driver=x;Server=a', true],
      ['inputFolder', '\\\\Server\\share\\a', '//server/share/b', false],
      ['inputFolder', '\\\\other\\share', '\\\\server\\share', true],
      ['outputFolder', '\\\\other\\share', './data', true],
      ['outputFolder', 'C:\\b', 'C:\\a', false],
      ['database', 'b', 'a', false]
    ];
    for (const [key, value, saved, expected] of cases) {
      assert.strictEqual(
        sendsSecretsElsewhere({ [key]: value }, { [key]: saved }, withString(key)),
        expected,
        `${key}: ${String(value)}, saved ${String(saved)}`
      );
    }
  });

  it('should count a new proxy as another server when the server is reached in clear', () => {
    const manifest = manifestOf([
      { type: 'string', key: 'host' },
      { type: 'proxy', key: 'proxy' }
    ]);
    const proxy = { enabled: true, url: 'http://proxy:3128' };
    const elsewhere = (host: string, next: unknown, saved: unknown) =>
      sendsSecretsElsewhere({ host, proxy: next }, { host, proxy: saved }, manifest);

    assert.strictEqual(elsewhere('http://server', proxy, null), true);
    assert.strictEqual(elsewhere('http://server', proxy, { ...proxy, enabled: false }), true);
    assert.strictEqual(elsewhere('http://server', proxy, { ...proxy, url: 'http://other:3128' }), true);
    assert.strictEqual(elsewhere('http://server', proxy, proxy), false);
    assert.strictEqual(elsewhere('http://server', { ...proxy, enabled: false }, null), false);
    assert.strictEqual(elsewhere('http://server', null, proxy), false);
    assert.strictEqual(elsewhere('https://server', proxy, null), false);
  });

  it('should count a connection no longer encrypted as another server', () => {
    const cases: Array<[string, unknown, unknown, boolean]> = [
      ['encryption', 'none', 'explicit', true],
      ['encryption', 'implicit', 'explicit', false],
      ['encryption', 'explicit', 'none', false],
      ['encryption', 'none', 'none', false],
      ['encryption', false, true, true],
      ['sslMode', false, true, true],
      ['sslMode', false, false, false],
      ['sslMode', undefined, true, false],
      ['protocol', 'http', 'https', true],
      ['securityMode', 'none', 'sign-and-encrypt', true],
      ['securityMode', 'sign', 'sign-and-encrypt', false],
      ['mode', 'none', 'other', false]
    ];
    for (const [key, value, saved, expected] of cases) {
      assert.strictEqual(
        sendsSecretsElsewhere({ [key]: value }, { [key]: saved }, withString(key)),
        expected,
        `${key}: ${String(value)}, saved ${String(saved)}`
      );
    }
  });

  it('should know the settings turning encryption off of every connector with a secret', () => {
    const encryptionLike = /encrypt|ssl|tls|protocol|securityMode/i;
    const unknown: Array<string> = [];
    const check = (id: string, attribute: OIBusObjectAttribute): void => {
      for (const child of attribute.attributes) {
        if (child.type === 'object') {
          check(id, child);
        } else if ((child.type === 'boolean' || child.type === 'string-select') && encryptionLike.test(child.key)) {
          const [encrypted, clear] =
            child.type === 'boolean'
              ? [true, false]
              : [child.selectableValues.at(-1), child.selectableValues.find(v => /^(none|http)$/.test(v))];
          if (!sendsSecretsElsewhere({ [child.key]: clear }, { [child.key]: encrypted }, attribute)) {
            unknown.push(`${id}: ${child.key}`);
          }
        }
      }
    };
    for (const manifest of [...northManifestList, ...southManifestList]) {
      check(manifest.id, manifest.settings);
    }
    assert.deepStrictEqual(unknown, []);
  });

  it('should tell whether a password is used', () => {
    const withUsername = manifestOf([
      { type: 'string', key: 'username' },
      { type: 'secret', key: 'password' },
      { type: 'secret', key: 'token' }
    ]);
    assert.strictEqual(isSecretUsed('password', { username: 'user' }, withUsername), true);
    assert.strictEqual(isSecretUsed('password', { username: ' ' }, withUsername), false);
    assert.strictEqual(isSecretUsed('password', {}, withUsername), false);
    assert.strictEqual(isSecretUsed('token', {}, withUsername), true);
    assert.strictEqual(isSecretUsed('password', {}, manifestOf([{ type: 'secret', key: 'password' }])), true);
    const notApplicable = manifestOf([], [{ targetPathFromRoot: 'token', referralPathFromRoot: 'type', values: ['token'] }]);
    assert.strictEqual(isSecretUsed('token', { type: 'none' }, notApplicable), false);

    const connectionStrings: Array<[string, boolean]> = [
      ['Driver={SQL Server};Server=a;Uid=user', true],
      ['DSN=a', true],
      ['Server=a;Trusted_Connection=no', true],
      ['Server=a;Database=password=;', true],
      ['Server=a;Trusted_Connection=Yes;', false],
      ['Provider=x;Integrated Security = SSPI', false],
      ['Server=a;Uid=user;Pwd=;', false],
      ['Password=b;Server=a', false]
    ];
    for (const [connectionString, expected] of connectionStrings) {
      assert.strictEqual(isSecretUsed('password', { connectionString }, withString('connectionString')), expected, connectionString);
    }
  });

  it('should tell whether an attribute applies', () => {
    const condition = (values: OIBusEnablingCondition['values'], operator?: OIBusEnablingCondition['operator']) =>
      manifestOf([], [{ targetPathFromRoot: 'password', referralPathFromRoot: 'type', values, operator }]);

    assert.strictEqual(isApplicable('password', {}, manifestOf([])), true);
    assert.strictEqual(isApplicable('password', { type: 'basic' }, condition(['basic'])), true);
    assert.strictEqual(isApplicable('password', { type: 'none' }, condition(['basic'], 'EQUALS')), false);
    assert.strictEqual(isApplicable('password', {}, condition([null])), true);
    assert.strictEqual(isApplicable('password', { type: 'basic-auth' }, condition(['basic'], 'CONTAINS')), true);
    assert.strictEqual(isApplicable('password', {}, condition(['basic'], 'CONTAINS')), false);
    assert.strictEqual(isApplicable('password', { type: 'none' }, condition(['none'], 'NOT_EQUAL')), false);
  });

  it('should keep a saved secret for the same server, require it again for another one, or drop it when not used', () => {
    const error = new OIBusValidationError(
      'Enter "password" again: the saved one is only kept for the server it was saved for, with the same encryption'
    );

    assert.strictEqual(keepSavedSecret('password', 'saved', false, true), 'saved');
    assert.strictEqual(keepSavedSecret('password', '', true, true), '');
    // The passphrase of a private key is never sent
    assert.strictEqual(keepSavedSecret('passphrase', 'saved', true, true), 'saved');
    assert.strictEqual(keepSavedSecret('password', 'saved', true, false), null);
    assert.throws(() => keepSavedSecret('password', 'saved', true, true), error);

    assert.strictEqual(keepSavedSecretOfUrl('password', 'saved', 'http://a/x', 'http://a'), 'saved');
    assert.strictEqual(keepSavedSecretOfUrl('password', 'saved', null, 'http://a'), 'saved');
    assert.strictEqual(keepSavedSecretOfUrl('password', null, 'http://b', 'http://a'), null);
    assert.throws(() => keepSavedSecretOfUrl('password', 'saved', 'http://b', 'http://a'), error);
  });

  describe('rows of an array', () => {
    const manifest = manifestOf([
      { type: 'string', key: 'name' },
      { type: 'secret', key: 'token' },
      { ...manifestOf([{ type: 'secret', key: 'password' }]), key: 'account' },
      { type: 'array', key: 'keys', rootAttribute: manifestOf([{ type: 'secret', key: 'value' }]) } as Partial<OIBusAttribute>
    ]);
    const saved = (name: string, id = name) => ({ name, token: `saved ${id}` });
    const row = (name: string, token = '') => ({ name, token });
    const match = (rows: Array<Record<string, unknown>>, savedRows: Array<Record<string, unknown>>) =>
      matchSavedRows(rows, savedRows, manifest, ({ name }) => ({ name })).map(found => found?.token ?? null);

    it('should find the saved row of each one, whatever its position', () => {
      const cases: Array<[string, Array<string>, Array<string>, Array<string | null>]> = [
        ['unchanged', ['a', 'b'], ['a', 'b'], ['saved a', 'saved b']],
        ['removed', ['a', 'b', 'c'], ['b', 'c'], ['saved b', 'saved c']],
        ['moved', ['a', 'b'], ['b', 'a'], ['saved b', 'saved a']],
        ['edited', ['a', 'b', 'c'], ['a', 'new', 'c'], ['saved a', 'saved b', 'saved c']],
        ['added', ['a'], ['a', 'new'], ['saved a', null]],
        ['edited and added', ['a'], ['new', 'other'], ['saved a', null]],
        ['removed and added', ['a', 'b'], ['b', 'new'], ['saved b', null]],
        ['duplicated', ['a'], ['a', 'a'], ['saved a', null]],
        ['first ones', [], ['a'], [null]]
      ];
      for (const [name, savedNames, names, expected] of cases) {
        assert.deepStrictEqual(
          match(
            names.map(element => row(element)),
            savedNames.map(element => saved(element))
          ),
          expected,
          name
        );
      }
      assert.deepStrictEqual(match([row('a'), row('a')], [saved('a', '1'), saved('a', '2')]), ['saved 1', 'saved 2']);
    });

    it('should ask for the secret again when several saved rows may be the one of a row', () => {
      const error = (name: string) =>
        new OIBusValidationError(`Enter "${name}" again in row 1: several rows changed, and the one it was saved for is not known`);
      // one removed and the other edited, two edited, one of two identical ones removed
      assert.throws(() => match([row('new')], [saved('a'), saved('b')]), error('token'));
      assert.throws(() => match([row('new'), row('other')], [saved('a'), saved('b')]), error('token'));
      assert.throws(() => match([row('a')], [saved('a', '1'), saved('a', '2')]), error('token'));
      assert.throws(
        () => match([{ name: 'new', account: { password: '' } }], [{ name: 'a', account: { password: 'saved' } }, saved('b')]),
        error('password')
      );
      assert.throws(
        () => match([{ name: 'new', token: 'entered', keys: [{ value: '' }] }], [{ name: 'a', keys: [{ value: 'saved' }] }, saved('b')]),
        error('value')
      );
      // nothing is lost when it is entered again, or when none was saved
      assert.deepStrictEqual(match([row('new', 'entered')], [saved('a'), saved('b')]), [null]);
      assert.deepStrictEqual(match([row('new')], [row('a'), row('b')]), [null]);
    });

    it('should tell a secret which is not a text', () => {
      assert.deepStrictEqual(
        [null, undefined, '', 'text', 0, 12, false].map(value => toSecretText('token', value)),
        ['', '', '', 'text', '0', '12', 'false']
      );
      assert.throws(() => toSecretText('token', ['a']), new OIBusValidationError('"token" must be a text'));
    });
  });

  it('should know which setting names the server of the secrets of every connector', () => {
    // Its secret signs the requests to AWS, and is never sent
    const withoutServer = ['aws-s3'];
    const withUnknownServer: Array<string> = [];
    const check = (id: string, attribute: OIBusObjectAttribute, parentHasServer: boolean): void => {
      const probe = Object.fromEntries(attribute.attributes.map(({ key }) => [key, '\\\\server\\share']));
      const hasServer = parentHasServer || sendsSecretsElsewhere(probe, {}, attribute);
      for (const child of attribute.attributes) {
        if (child.type === 'secret' && !hasServer) {
          withUnknownServer.push(id);
        } else if (child.type === 'object') {
          check(id, child, hasServer);
        } else if (child.type === 'array') {
          check(id, child.rootAttribute, hasServer);
        }
      }
    };
    for (const manifest of [...northManifestList, ...southManifestList]) {
      check(manifest.id, manifest.settings, false);
    }
    assert.deepStrictEqual(withUnknownServer, withoutServer);
  });
});

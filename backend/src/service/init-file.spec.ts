import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import type { OIBusInitFileDTO } from '../../shared/model/api/init-file.model';

import JoiValidator from '../web-server/controllers/validators/joi.validator';
import {
  checkInitFile,
  createInitFileTemplate,
  INIT_FILE_NAME,
  InitFileError,
  isNewOIBus,
  parseInitFile,
  prepareInitFile,
  readInitFile,
  toInitConfig,
  withInitOptions
} from './init-file';

const registration = {
  host: 'https://instance.oianalytics.com',
  proxy: { enabled: false },
  useApiGateway: false,
  apiGatewayHeaderKey: null,
  apiGatewayHeaderValue: null,
  apiGatewayBaseEndpoint: null,
  certificateValidation: 'standard',
  trustedCertificateId: null,
  commandRefreshInterval: 60,
  commandRetryInterval: 10,
  messageRetryInterval: 10,
  commandPermissions: {
    updateVersion: true,
    operate: true,
    configureEngine: true,
    configureDataFlow: true,
    manageCertificates: true,
    configureCustomCode: false,
    manageAccess: true,
    manageRegistration: true,
    connectToDataSources: true,
    manageCache: true,
    diagnostics: false,
    setpoint: false
  }
};

const scanMode = { name: 'Every 5 seconds', description: '', type: 'cron', cron: '*/5 * * * * *' };

const throwsInitFileError = (fn: () => unknown, ...messages: Array<string>) =>
  assert.throws(fn, (error: unknown) => {
    assert.ok(error instanceof InitFileError);
    assert.deepStrictEqual(error.errors, messages);
    return true;
  });

describe('Init file', () => {
  let validator: JoiValidator;

  beforeEach(() => {
    validator = new JoiValidator();
  });

  describe('createInitFileTemplate', () => {
    it('should be valid, with the default engine settings and account, and nothing to create', async () => {
      const template = createInitFileTemplate();

      assert.deepStrictEqual(await checkInitFile(template, validator), []);
      assert.strictEqual(template.engine.general.name, 'OIBus');
      assert.strictEqual(template.engine.webServer.port, 2223);
      assert.deepStrictEqual(template.engine.webServer.https, { enabled: true, certificateId: null });
      assert.deepStrictEqual(template.admin, { login: 'admin', password: null });
      assert.deepStrictEqual(
        [template.scanModes, template.northConnectors, template.southConnectors, template.registration],
        [[], [], [], null]
      );
    });

    it('should return a new object each time', () => {
      const template = createInitFileTemplate();
      template.engine.general.name = 'changed';

      assert.strictEqual(createInitFileTemplate().engine.general.name, 'OIBus');
    });
  });

  describe('parseInitFile', () => {
    it('should read a valid file', () => {
      assert.deepStrictEqual(parseInitFile('{"scanModes":[],"registration":null,"admin":{"login":"admin","password":null}}'), {
        scanModes: [],
        registration: null,
        admin: { login: 'admin', password: null }
      });
    });

    it('should write the keys of the init file of OIBus 3 in their sections', () => {
      const file = parseInitFile(
        '{"engineName":"Line 1","adminUsername":"operator","adminPassword":"a long password","port":3000,"https":false}'
      );

      assert.deepStrictEqual(
        file,
        withInitOptions({}, { engineName: 'Line 1', adminUsername: 'operator', adminPassword: 'a long password', port: 3000, https: false })
      );
    });

    it('should refuse the keys of the init file of OIBus 3 of the wrong type', () => {
      throwsInitFileError(() => parseInitFile('{"port":"2223","https":"true"}'), '"port" must be a number', '"https" must be a boolean');
    });

    it('should refuse what is not a JSON object', () => {
      assert.throws(() => parseInitFile('{invalid'), /It is not valid JSON/);
      throwsInitFileError(() => parseInitFile('[]'), 'It must be a JSON object');
      throwsInitFileError(() => parseInitFile('null'), 'It must be a JSON object');
    });

    it('should refuse unknown sections and sections of the wrong type', () => {
      throwsInitFileError(
        () => parseInitFile('{"scanMode":[],"scanModes":{},"engine":[],"registration":"x","southConnectors":null}'),
        'Unknown section "scanMode": the sections are "engine", "admin", "scanModes", "northConnectors", "southConnectors", "registration"',
        '"scanModes" must be a list',
        '"engine" must be an object',
        '"registration" must be an object or null',
        '"southConnectors" must be a list'
      );
    });
  });

  describe('readInitFile', () => {
    let folder: string;

    beforeEach(async () => {
      folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-init-'));
    });

    afterEach(async () => {
      await fs.rm(folder, { recursive: true, force: true });
    });

    it('should return null without a file, and read it otherwise', async () => {
      const filePath = path.join(folder, INIT_FILE_NAME);
      assert.strictEqual(readInitFile(filePath), null);

      await fs.writeFile(filePath, '{"scanModes":[]}');
      assert.deepStrictEqual(readInitFile(filePath), { scanModes: [] });
    });
  });

  describe('withInitOptions', () => {
    it('should leave the file as it is without options', () => {
      const file: OIBusInitFileDTO = { scanModes: [] };

      assert.deepStrictEqual(withInitOptions(file, {}), { scanModes: [] });
    });

    it('should write the options in the sections of the file, without changing it', () => {
      const file = createInitFileTemplate();
      file.engine.webServer.https = { enabled: true, certificateId: 'certificate' };

      const result = withInitOptions(file, {
        engineName: 'Line 1',
        port: 3000,
        https: false,
        adminUsername: 'operator',
        adminPassword: 'a long password'
      });

      assert.strictEqual(result.engine!.general.name, 'Line 1');
      assert.strictEqual(result.engine!.webServer.port, 3000);
      assert.deepStrictEqual(result.engine!.webServer.https, { enabled: false, certificateId: 'certificate' });
      assert.deepStrictEqual(result.admin, { login: 'operator', password: 'a long password' });
      assert.strictEqual(file.engine.general.name, 'OIBus');
      assert.deepStrictEqual(file.admin, { login: 'admin', password: null });
    });

    it('should start the sections the file does not have from the template', () => {
      const result = withInitOptions({ scanModes: [] }, { port: 3000, adminPassword: 'a long password' });

      assert.deepStrictEqual(result.engine, {
        ...createInitFileTemplate().engine,
        webServer: { ...createInitFileTemplate().engine.webServer, port: 3000 }
      });
      assert.deepStrictEqual(result.admin, { login: 'admin', password: 'a long password' });
      assert.deepStrictEqual(result.scanModes, []);
    });

    it('should keep the login of the file when only the password is given', () => {
      const result = withInitOptions({ admin: { login: 'operator', password: null } }, { adminPassword: 'a long password' });

      assert.deepStrictEqual(result.admin, { login: 'operator', password: 'a long password' });
      assert.strictEqual(result.engine, undefined);
    });
  });

  describe('toInitConfig', () => {
    it('should take the engine name, the web server and the account of the file', () => {
      const file = withInitOptions(createInitFileTemplate(), { engineName: 'Line 1', port: 3000, https: false, adminPassword: 'password' });

      assert.deepStrictEqual(toInitConfig(file), {
        engineName: 'Line 1',
        port: 3000,
        https: false,
        adminUsername: 'admin',
        adminPassword: 'password'
      });
    });

    it('should leave out what the file does not have', () => {
      assert.deepStrictEqual(toInitConfig({ admin: { login: 'admin', password: null } }), {
        engineName: undefined,
        port: undefined,
        https: undefined,
        adminUsername: 'admin',
        adminPassword: undefined
      });
    });
  });

  describe('checkInitFile', () => {
    it('should accept a file to create a configuration', async () => {
      const file: OIBusInitFileDTO = {
        scanModes: [scanMode],
        registration
      } as unknown as OIBusInitFileDTO;

      assert.deepStrictEqual(await checkInitFile(file, validator), []);
    });

    it('should accept a file without any section', async () => {
      assert.deepStrictEqual(await checkInitFile({}, validator), []);
    });

    it('should name each element that is not valid', async () => {
      const template = createInitFileTemplate();
      const file = {
        engine: { ...template.engine, proxyServer: { ...template.engine.proxyServer, port: 2223 } },
        admin: { login: 'ad', password: 'short' },
        scanModes: [scanMode, scanMode, { ...scanMode, name: 'Wrong', cron: 'not a cron' }],
        northConnectors: [{ name: 'North', type: 'unknown', settings: {} }],
        southConnectors: [{ name: 'South', type: 'modbus', settings: { host: 'localhost' } }],
        registration: { ...registration, host: undefined }
      } as unknown as OIBusInitFileDTO;

      const errors = await checkInitFile(file, validator);

      assert.deepStrictEqual(
        errors.map(error => error.split(':')[0]),
        [
          'engine',
          'admin',
          'admin',
          'scanModes[1] ("Every 5 seconds")',
          'scanModes[2] ("Wrong")',
          'northConnectors[0] ("North")',
          'southConnectors[0] ("South")',
          'registration'
        ]
      );
      assert.ok(errors[0].includes('can not use the same port'));
      assert.strictEqual(errors[5], 'northConnectors[0] ("North"): unknown type "unknown"');
    });

    it('should refuse two connectors of a section with the same name', async () => {
      const file = {
        northConnectors: [
          { name: 'North', type: 'console', settings: { verbose: false } },
          { name: 'North', type: 'console', settings: { verbose: false } }
        ]
      } as unknown as OIBusInitFileDTO;

      assert.deepStrictEqual(await checkInitFile(file, validator), [
        'northConnectors[1] ("North"): the name is used by another connector of this section'
      ]);
    });
  });

  describe('prepareInitFile', () => {
    let folder: string;

    beforeEach(async () => {
      folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-init-'));
    });

    afterEach(async () => {
      await fs.rm(folder, { recursive: true, force: true });
    });

    const readWritten = async (): Promise<OIBusInitFileDTO> => JSON.parse(await fs.readFile(path.join(folder, INIT_FILE_NAME), 'utf8'));

    it('should write the template with the options, for the user running OIBus only', async () => {
      assert.strictEqual(await prepareInitFile(folder, null, { engineName: 'Line 1', adminPassword: 'a long password' }, validator), true);

      const expected = withInitOptions(createInitFileTemplate(), { engineName: 'Line 1', adminPassword: 'a long password' });
      assert.deepStrictEqual(await readWritten(), expected);
      if (process.platform !== 'win32') {
        assert.strictEqual(fsSync.statSync(path.join(folder, INIT_FILE_NAME)).mode & 0o777, 0o600);
      }
    });

    it('should write the file given with the options, over a file already there', async () => {
      const source = path.join(folder, 'deployment.json');
      await fs.writeFile(source, JSON.stringify({ scanModes: [scanMode], registration }));
      await fs.writeFile(path.join(folder, INIT_FILE_NAME), '{}', { mode: 0o644 });

      assert.strictEqual(await prepareInitFile(folder, source, { port: 3000 }, validator), true);

      const written = await readWritten();
      assert.deepStrictEqual(written.scanModes, [scanMode]);
      assert.deepStrictEqual(written.registration, registration);
      assert.strictEqual(written.engine!.webServer.port, 3000);
      if (process.platform !== 'win32') {
        assert.strictEqual(fsSync.statSync(path.join(folder, INIT_FILE_NAME)).mode & 0o777, 0o600);
      }
    });

    it('should not write anything in a data folder that has a configuration', async () => {
      await fs.writeFile(path.join(folder, 'oibus.db'), 'SQLite format 3');

      assert.strictEqual(await prepareInitFile(folder, null, {}, validator), false);
      assert.strictEqual(fsSync.existsSync(path.join(folder, INIT_FILE_NAME)), false);
    });

    it('should write the file in a data folder whose configuration is still empty, as OIBus starts as a new OIBus', async () => {
      // created by a first start stopped before its migrations
      await fs.writeFile(path.join(folder, 'oibus.db'), '');

      assert.strictEqual(isNewOIBus(folder), true);
      assert.strictEqual(await prepareInitFile(folder, null, {}, validator), true);
      assert.deepStrictEqual(await readWritten(), createInitFileTemplate());
    });

    it('should refuse a file that is not valid, without writing it', async () => {
      const source = path.join(folder, 'deployment.json');
      await fs.writeFile(source, JSON.stringify({ scanModes: [{ ...scanMode, cron: 'not a cron' }] }));

      await assert.rejects(prepareInitFile(folder, source, {}, validator), (error: unknown) => {
        assert.ok(error instanceof InitFileError);
        assert.strictEqual(error.errors.length, 1);
        assert.ok(error.errors[0].startsWith('scanModes[0] ("Every 5 seconds")'));
        return true;
      });
      assert.strictEqual(fsSync.existsSync(path.join(folder, INIT_FILE_NAME)), false);
    });
  });
});

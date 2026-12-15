import assert from 'node:assert/strict';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, type Mock, mock } from 'node:test';

import type { RegistrationSettingsCommandDTO } from '../../shared/model/api/engine.model';
import type { OIBusInitFileDTO } from '../../shared/model/api/init-file.model';
import type { ScanModeCommandDTO } from '../../shared/model/api/scan-mode.model';

import type { OIAnalyticsRegistration } from '../model/oianalytics-registration.model';
import { OIAnalyticsResponseError, OIBusValidationError } from '../model/types';
import PinoLogger from '../tests/__mocks__/service/logger/logger.mock';
import { createMock, flushPromises, type Mocked } from '../tests/utils/test-utils';
import JoiValidator from '../web-server/controllers/validators/joi.validator';
import { createInitFileTemplate, FAILED_INIT_FILE_NAME, INIT_FILE_NAME } from './init-file';
import InitFileService, { loadInitFile } from './init-file.service';
import type NorthService from './north.service';
import type OianalyticsRegistrationService from './oia/oianalytics-registration.service';
import type OIBusService from './oibus.service';
import type ScanModeService from './scan-mode.service';
import type SouthService from './south.service';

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
} as unknown as RegistrationSettingsCommandDTO;

const scanMode = { name: 'Every 5 seconds', description: '', type: 'cron', cron: '*/5 * * * * *' } as ScanModeCommandDTO;

describe('Init file service', () => {
  let folder: string;
  let previousFolder: string;
  let consoleError: Mock<typeof console.error>;

  beforeEach(async () => {
    previousFolder = process.cwd();
    folder = await fs.mkdtemp(path.join(os.tmpdir(), 'oibus-init-service-'));
    process.chdir(folder);
    consoleError = mock.method(console, 'error', () => undefined);
    mock.method(console, 'warn', () => undefined);
  });

  afterEach(async () => {
    mock.restoreAll();
    mock.timers.reset();
    process.chdir(previousFolder);
    await fs.rm(folder, { recursive: true, force: true });
  });

  // The registration is sent in the background: waits for what it does with the file. The file system answers on its own
  // time (slower on a loaded CI runner), so the wait is bounded in time, not in turns of the event loop (`Date` is not
  // mocked: only `setTimeout` is)
  const waitForRemoval = async (name: string) => {
    const deadline = Date.now() + 5000;
    while (fsSync.existsSync(name) && Date.now() < deadline) {
      await flushPromises();
    }
  };
  const writeFile = (name: string, content: unknown) => fs.writeFile(name, typeof content === 'string' ? content : JSON.stringify(content));
  const readFile = async (name: string): Promise<unknown> => JSON.parse(await fs.readFile(name, 'utf8'));

  describe('loadInitFile', () => {
    let validator: JoiValidator;

    beforeEach(() => {
      validator = new JoiValidator();
    });

    it('should return null without a file', async () => {
      assert.strictEqual(await loadInitFile(true, validator), null);
    });

    it('should return a valid file of a new OIBus, and keep it until it is applied', async () => {
      await writeFile(INIT_FILE_NAME, { scanModes: [scanMode] });

      assert.deepStrictEqual(await loadInitFile(true, validator), { scanModes: [scanMode] });
      assert.ok(fsSync.existsSync(INIT_FILE_NAME));
    });

    it('should keep a file that cannot be read as the failed file', async () => {
      await writeFile(INIT_FILE_NAME, '{invalid');

      assert.strictEqual(await loadInitFile(true, validator), null);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
      assert.strictEqual(await fs.readFile(FAILED_INIT_FILE_NAME, 'utf8'), '{invalid');
    });

    it('should keep a file that is not valid as the failed file', async () => {
      await writeFile(INIT_FILE_NAME, { scanModes: [{ ...scanMode, cron: 'not a cron' }] });

      assert.strictEqual(await loadInitFile(true, validator), null);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
      assert.deepStrictEqual(await readFile(FAILED_INIT_FILE_NAME), { scanModes: [{ ...scanMode, cron: 'not a cron' }] });
      assert.ok(String(consoleError.mock.calls[0].arguments[0]).includes('scanModes[0]'));
    });

    it('should remove the file of an OIBus that has a configuration without applying it', async () => {
      await writeFile(INIT_FILE_NAME, { scanModes: [scanMode], registration });

      assert.strictEqual(await loadInitFile(false, validator), null);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
    });

    it('should return the registration left to send by a previous start', async () => {
      await writeFile(INIT_FILE_NAME, { registration });

      assert.deepStrictEqual(await loadInitFile(false, validator), { registration });
      assert.ok(fsSync.existsSync(INIT_FILE_NAME));
    });
  });

  describe('InitFileService', () => {
    let oIBusService: Mocked<OIBusService>;
    let scanModeService: Mocked<ScanModeService>;
    let northService: Mocked<NorthService>;
    let southService: Mocked<SouthService>;
    let registrationService: Mocked<OianalyticsRegistrationService>;
    let logger: PinoLogger;
    let service: InitFileService;
    let status: OIAnalyticsRegistration['status'];

    beforeEach(() => {
      status = 'NOT_REGISTERED';
      oIBusService = createMock<OIBusService>({
        getEngineSettings: () =>
          ({ webServer: { https: { enabled: true, certificateId: 'generated' } } }) as ReturnType<OIBusService['getEngineSettings']>
      });
      scanModeService = createMock<ScanModeService>();
      northService = createMock<NorthService>();
      southService = createMock<SouthService>();
      registrationService = createMock<OianalyticsRegistrationService>({
        getRegistrationSettings: () => ({ status }) as OIAnalyticsRegistration
      });
      logger = new PinoLogger();
      service = new InitFileService(oIBusService, scanModeService, northService, southService, registrationService, logger, 1000);
    });

    afterEach(() => {
      service.stop();
    });

    it('should apply the sections of a new OIBus as its account, then remove the file', async () => {
      const template = createInitFileTemplate();
      const north = { name: 'North', type: 'console' };
      const south = { name: 'South', type: 'modbus' };
      const file = {
        engine: template.engine,
        admin: { login: 'operator', password: 'a long password' },
        scanModes: [scanMode],
        northConnectors: [north],
        southConnectors: [south]
      } as unknown as OIBusInitFileDTO;
      await writeFile(INIT_FILE_NAME, file);

      await service.start(file, true);

      // the web server keeps the certificate OIBus generated for it
      assert.deepStrictEqual(oIBusService.updateEngineSettings.mock.calls[0].arguments, [
        { ...template.engine, webServer: { ...template.engine.webServer, https: { enabled: true, certificateId: 'generated' } } },
        'system'
      ]);
      assert.deepStrictEqual(scanModeService.create.mock.calls[0].arguments, [scanMode, 'system']);
      assert.deepStrictEqual(northService.create.mock.calls[0].arguments, [north, null, 'system']);
      assert.deepStrictEqual(southService.create.mock.calls[0].arguments, [south, null, 'system']);
      assert.strictEqual(registrationService.register.mock.calls.length, 0);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
      assert.strictEqual(fsSync.existsSync(FAILED_INIT_FILE_NAME), false);
      assert.strictEqual(logger.info.mock.calls[0].arguments[0], 'The init file was applied');
    });

    it('should create the other elements when one cannot be, and keep the file as the failed file', async () => {
      const file = { scanModes: [scanMode, { ...scanMode, name: 'Other' }] } as unknown as OIBusInitFileDTO;
      scanModeService.create.mock.mockImplementationOnce(async () => {
        throw new OIBusValidationError('Scan mode name already exists');
      });

      await service.start(file, true);

      assert.strictEqual(scanModeService.create.mock.calls.length, 2);
      assert.strictEqual(scanModeService.create.mock.calls[0].arguments[1], 'system');
      assert.deepStrictEqual(await readFile(FAILED_INIT_FILE_NAME), file);
      assert.ok(logger.error.mock.calls[0].arguments[0].includes('scan mode "Every 5 seconds": Scan mode name already exists'));
    });

    it('should only send the registration left by a previous start', async () => {
      await service.start({ registration }, false);
      await flushPromises();

      assert.strictEqual(oIBusService.updateEngineSettings.mock.calls.length, 0);
      assert.strictEqual(registrationService.register.mock.calls.length, 1);
      assert.strictEqual(registrationService.register.mock.calls[0].arguments[1], 'system');
      await waitForRemoval(INIT_FILE_NAME);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
    });

    it('should not send the registration of an OIBus already registered', async () => {
      status = 'PENDING';
      await writeFile(INIT_FILE_NAME, { registration });

      await service.start({ registration }, false);

      assert.strictEqual(registrationService.register.mock.calls.length, 0);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
    });

    it('should send the registration again until OIAnalytics answers, the file keeping only the registration', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      registrationService.register.mock.mockImplementationOnce(async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      });
      await writeFile(INIT_FILE_NAME, { scanModes: [scanMode], registration });

      await service.start({ scanModes: [scanMode], registration } as unknown as OIBusInitFileDTO, true);
      await flushPromises();

      assert.strictEqual(registrationService.register.mock.calls.length, 1);
      assert.deepStrictEqual(await readFile(INIT_FILE_NAME), { registration });
      assert.ok(logger.warn.mock.calls[0].arguments[0].includes('sent again in 1 s: getaddrinfo ENOTFOUND'));

      mock.timers.tick(1000);
      await flushPromises();
      await flushPromises();

      assert.strictEqual(registrationService.register.mock.calls.length, 2);
      // the command sent is not the one of the file, which register completes
      assert.deepStrictEqual(registrationService.register.mock.calls[1].arguments[0], registration);
      assert.notStrictEqual(registrationService.register.mock.calls[1].arguments[0], registration);
      await waitForRemoval(INIT_FILE_NAME);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
    });

    it('should refuse to trust the certificate of OIAnalytics', async () => {
      await service.start({ registration }, false);
      await flushPromises();

      const trustCertificate = registrationService.register.mock.calls[0].arguments[2];
      assert.throws(() => trustCertificate({} as Parameters<typeof trustCertificate>[0]), OIBusValidationError);
    });

    it('should not send again a registration that is not valid', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      registrationService.register.mock.mockImplementationOnce(async () => {
        throw new OIBusValidationError('Certificate not trusted');
      });

      await service.start({ registration }, false);
      await flushPromises();
      mock.timers.tick(1000);
      await flushPromises();

      assert.strictEqual(registrationService.register.mock.calls.length, 1);
      assert.ok(logger.error.mock.calls[0].arguments[0].includes('Certificate not trusted'));
      await waitForRemoval(INIT_FILE_NAME);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
    });

    it('should stop sending the registration once stopped', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      registrationService.register.mock.mockImplementation(async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      });

      await service.start({ registration }, false);
      await flushPromises();
      service.stop();
      mock.timers.tick(1000);
      await flushPromises();

      assert.strictEqual(registrationService.register.mock.calls.length, 1);
      assert.deepStrictEqual(await readFile(INIT_FILE_NAME), { registration });
    });

    it('should not send again a registration OIAnalytics refuses', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      registrationService.register.mock.mockImplementationOnce(async () => {
        throw new OIAnalyticsResponseError(404, 'Not Found');
      });
      await writeFile(INIT_FILE_NAME, { registration });

      await service.start({ registration }, false);
      await flushPromises();
      mock.timers.tick(1000);
      await flushPromises();

      assert.strictEqual(registrationService.register.mock.calls.length, 1);
      assert.ok(logger.error.mock.calls[0].arguments[0].includes('404 - Not Found'));
      await waitForRemoval(INIT_FILE_NAME);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
    });

    it('should send the registration again after a server error of OIAnalytics', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      registrationService.register.mock.mockImplementationOnce(async () => {
        throw new OIAnalyticsResponseError(503, 'Service Unavailable');
      });

      await service.start({ registration }, false);
      await flushPromises();
      mock.timers.tick(1000);
      await flushPromises();
      await flushPromises();

      assert.strictEqual(registrationService.register.mock.calls.length, 2);
      assert.ok(logger.warn.mock.calls[0].arguments[0].includes('503 - Service Unavailable'));
    });

    it('should not send the registration again once OIBus has been registered in the meantime', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      registrationService.register.mock.mockImplementationOnce(async () => {
        throw new Error('getaddrinfo ENOTFOUND');
      });
      await writeFile(INIT_FILE_NAME, { registration });

      await service.start({ registration }, false);
      await flushPromises();
      // registered from the web interface before the next attempt
      status = 'PENDING';
      mock.timers.tick(1000);
      await flushPromises();

      assert.strictEqual(registrationService.register.mock.calls.length, 1);
      assert.ok(logger.info.mock.calls.some(call => call.arguments[0].includes('registered in the meantime')));
      await waitForRemoval(INIT_FILE_NAME);
      assert.strictEqual(fsSync.existsSync(INIT_FILE_NAME), false);
    });

    it('should not send the registration again when the file cannot be removed once sent', async () => {
      mock.timers.enable({ apis: ['setTimeout'] });
      const rm = mock.method(fs, 'rm', async () => {
        throw new Error('EPERM');
      });
      await service.start({ registration }, false);
      await flushPromises();
      await flushPromises();
      mock.timers.tick(1000);
      await flushPromises();
      rm.mock.restore();

      assert.strictEqual(registrationService.register.mock.calls.length, 1);
      assert.ok(logger.error.mock.calls[0].arguments[0].includes('could not be removed, remove it by hand: EPERM'));
    });
  });
});

import fs from 'node:fs/promises';

import type { RegistrationSettingsCommandDTO } from '../../shared/model/api/engine.model';
import type { OIBusInitFileDTO } from '../../shared/model/api/init-file.model';

import type { ILogger } from '../model/logger.model';
import { OIAnalyticsResponseError, OIBusValidationError } from '../model/types';
import type JoiValidator from '../web-server/controllers/validators/joi.validator';
import { checkInitFile, FAILED_INIT_FILE_NAME, INIT_FILE_NAME, InitFileError, readInitFile } from './init-file';
import type NorthService from './north.service';
import type OianalyticsRegistrationService from './oia/oianalytics-registration.service';
import type OIBusService from './oibus.service';
import type ScanModeService from './scan-mode.service';
import type SouthService from './south.service';
import { getErrorMessage } from './utils';

const REGISTRATION_RETRY_INTERVAL = 60_000;

const isValidationError = (error: unknown): boolean =>
  error instanceof OIBusValidationError || (error instanceof Error && error.name === 'ValidationError');

/** OIAnalytics refused the registration: sending it again would not change its answer (unlike a timeout or a server error) */
const isRefusedByOIAnalytics = (error: unknown): boolean =>
  error instanceof OIAnalyticsResponseError && error.statusCode < 500 && ![408, 429].includes(error.statusCode);

/** Writes an init file for the user running OIBus only: it may hold passwords */
const writeInitFile = async (filePath: string, file: OIBusInitFileDTO): Promise<void> => {
  await fs.writeFile(filePath, `${JSON.stringify(file, null, 2)}\n`, { mode: 0o600 });
  await fs.chmod(filePath, 0o600);
};

/**
 * Reads the init file of the data folder (the current folder) before OIBus creates its configuration, and keeps it only
 * when OIBus applies it:
 * - in a new OIBus, a valid file;
 * - in an OIBus that has a configuration, a file left with only the registration to send (see
 *   `InitFileService.start`): any other is left over, and removed without being applied.
 * A file that is not valid is renamed `oibus.init.failed.json`: OIBus starts with its default configuration.
 * @param newOIBus whether the data folder had no configuration before this start
 */
export const loadInitFile = async (newOIBus: boolean, validator: JoiValidator): Promise<OIBusInitFileDTO | null> => {
  let file: OIBusInitFileDTO | null;
  try {
    file = readInitFile();
  } catch (error: unknown) {
    console.error(`${getErrorMessage(error)}\nOIBus starts without it; it is kept as ${FAILED_INIT_FILE_NAME}.`);
    await fs.rename(INIT_FILE_NAME, FAILED_INIT_FILE_NAME);
    return null;
  }
  if (!file) {
    return null;
  }
  if (!newOIBus) {
    if (Object.keys(file).length === 1 && file.registration) {
      return file;
    }
    console.warn(`${INIT_FILE_NAME} is removed without being applied: OIBus already has a configuration.`);
    await fs.rm(INIT_FILE_NAME, { force: true });
    return null;
  }
  const errors = await checkInitFile(file, validator);
  if (errors.length > 0) {
    console.error(`${new InitFileError(errors).message}\nOIBus starts without it; it is kept as ${FAILED_INIT_FILE_NAME}.`);
    await fs.rename(INIT_FILE_NAME, FAILED_INIT_FILE_NAME);
    return null;
  }
  return file;
};

/**
 * Applies the init file of a new OIBus once its services are running and before its web server starts. OIBus has already
 * created its engine settings and its account with the name, the port, the protocol and the credentials of the file (see
 * `toInitConfig`).
 */
export default class InitFileService {
  private readonly oIBusService: OIBusService;
  private readonly scanModeService: ScanModeService;
  private readonly northService: NorthService;
  private readonly southService: SouthService;
  private readonly registrationService: OianalyticsRegistrationService;
  private readonly logger: ILogger;
  private readonly registrationRetryInterval: number;
  private registrationTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  constructor(
    oIBusService: OIBusService,
    scanModeService: ScanModeService,
    northService: NorthService,
    southService: SouthService,
    registrationService: OianalyticsRegistrationService,
    logger: ILogger,
    registrationRetryInterval = REGISTRATION_RETRY_INTERVAL
  ) {
    this.oIBusService = oIBusService;
    this.scanModeService = scanModeService;
    this.northService = northService;
    this.southService = southService;
    this.registrationService = registrationService;
    this.logger = logger;
    this.registrationRetryInterval = registrationRetryInterval;
  }

  /**
   * Applies the file (see `loadInitFile`), then removes it. The registration is sent in the background, and the file keeps
   * it until OIAnalytics answers, so that it is sent again after a restart.
   * @param newOIBus whether the data folder had no configuration before this start: only the registration of the file is
   * sent otherwise
   */
  async start(file: OIBusInitFileDTO, newOIBus: boolean): Promise<void> {
    // As the account of a new OIBus, created by OIBus itself (in the background: its password is being hashed)
    const createdBy = 'system';
    if (newOIBus) {
      const errors = await this.apply(file, createdBy);
      if (errors.length > 0) {
        this.logger.error(
          `The init file was applied without ${errors.length} element(s), kept in ${FAILED_INIT_FILE_NAME}:\n- ${errors.join('\n- ')}`
        );
        await writeInitFile(FAILED_INIT_FILE_NAME, file);
      } else {
        this.logger.info('The init file was applied');
      }
    }

    if (file.registration && this.registrationService.getRegistrationSettings().status === 'NOT_REGISTERED') {
      await writeInitFile(INIT_FILE_NAME, { registration: file.registration });
      void this.sendRegistration(file.registration, createdBy);
    } else {
      await fs.rm(INIT_FILE_NAME, { force: true });
    }
  }

  stop(): void {
    this.stopped = true;
    if (this.registrationTimer) {
      clearTimeout(this.registrationTimer);
      this.registrationTimer = null;
    }
  }

  /**
   * Creates the engine settings and the entities of the file, as the requests of the API create them. One that cannot be
   * created (its name already used, a scan mode it refers to missing) does not keep the others from being created.
   * @returns what could not be created, and why
   */
  private async apply(file: OIBusInitFileDTO, createdBy: string): Promise<Array<string>> {
    const errors: Array<string> = [];
    const run = async (label: string, create: () => Promise<unknown>) => {
      try {
        await create();
      } catch (error: unknown) {
        errors.push(`${label}: ${getErrorMessage(error)}`);
      }
    };

    if (file.engine) {
      const engine = file.engine;
      // The web server already serves the protocol of the file, with the certificate OIBus generated for it
      const https = this.oIBusService.getEngineSettings().webServer.https;
      await run('engine', () =>
        this.oIBusService.updateEngineSettings({ ...engine, webServer: { ...engine.webServer, https } }, createdBy)
      );
    }
    for (const scanMode of file.scanModes ?? []) {
      await run(`scan mode "${scanMode.name}"`, () => this.scanModeService.create(scanMode, createdBy));
    }
    for (const north of file.northConnectors ?? []) {
      await run(`north connector "${north.name}"`, () => this.northService.create(north, null, createdBy));
    }
    for (const south of file.southConnectors ?? []) {
      await run(`south connector "${south.name}"`, () => this.southService.create(south, null, createdBy));
    }
    return errors;
  }

  /**
   * Sends the registration, and again every minute until OIAnalytics answers: the network is often not ready yet at the
   * first start of a machine. The init file is removed once it is sent, when OIAnalytics or OIBus refuses it, and when
   * OIBus has been registered otherwise in the meantime (from its web interface).
   */
  private async sendRegistration(registration: RegistrationSettingsCommandDTO, createdBy: string): Promise<void> {
    this.registrationTimer = null;
    if (this.stopped) {
      return;
    }
    if (this.registrationService.getRegistrationSettings().status !== 'NOT_REGISTERED') {
      this.logger.info('The registration of the init file is not sent: OIBus has been registered in the meantime');
      await this.removeInitFile();
      return;
    }
    try {
      // `register` completes the command it receives
      await this.registrationService.register(structuredClone(registration), createdBy, () => {
        throw new OIBusValidationError(
          'The certificate of OIAnalytics is not trusted: an init file cannot trust one, select a certificate validation that accepts it'
        );
      });
    } catch (error: unknown) {
      if (isValidationError(error) || isRefusedByOIAnalytics(error)) {
        this.logger.error(`The registration of the init file is not sent: ${getErrorMessage(error)}`);
        await this.removeInitFile();
        return;
      }
      this.logger.warn(
        `The registration of the init file could not be sent to ${registration.host}, sent again in ` +
          `${this.registrationRetryInterval / 1000} s: ${getErrorMessage(error)}`
      );
      if (!this.stopped) {
        this.registrationTimer = setTimeout(() => this.sendRegistration(registration, createdBy), this.registrationRetryInterval);
      }
      return;
    }
    this.logger.info(
      `The registration of the init file was sent to ${registration.host}: accept it in OIAnalytics with the activation code ` +
        `shown in the registration settings`
    );
    await this.removeInitFile();
  }

  /** Once the registration is sent or refused: a file OIBus cannot remove is not a reason to send it again */
  private async removeInitFile(): Promise<void> {
    try {
      await fs.rm(INIT_FILE_NAME, { force: true });
    } catch (error: unknown) {
      this.logger.error(`${INIT_FILE_NAME} could not be removed, remove it by hand: ${getErrorMessage(error)}`);
    }
  }
}

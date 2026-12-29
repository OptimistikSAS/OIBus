import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

import { DateTime } from 'luxon';

import type { RegistrationSettingsCommandDTO, RegistrationSettingsDTO } from '../../../shared/model/api/engine.model';
import type { GetUserInfo } from '../../../shared/model/common/types';
import type { ProxySettings } from '../../../shared/model/connector/proxy.model';
import type {
  CommandPermission,
  OIBusConnectionTestResult,
  RegistrationCommandPermissions
} from '../../../shared/model/domain/engine.model';
import { COMMAND_PERMISSIONS, usesTls } from '../../../shared/model/domain/engine.model';
import type {
  PresentedServerIdentity,
  ServerIdentity,
  ServerTrustState,
  X509ServerIdentityDetails
} from '../../../shared/model/domain/server-identity.model';

import type { ILogger } from '../../model/logger.model';
import type {
  OIAnalyticsRegistration,
  OIAnalyticsRegistrationEditCommand,
  OIAnalyticsRegistrationToken
} from '../../model/oianalytics-registration.model';
import { NotFoundError, OIBusValidationError } from '../../model/types';
import type CertificateRepository from '../../repository/config/certificate.repository';
import type EngineRepository from '../../repository/config/engine.repository';
import type OIAnalyticsRegistrationRepository from '../../repository/config/oianalytics-registration.repository';
import type JoiValidator from '../../web-server/controllers/validators/joi.validator';
import { oianalyticsRegistrationSettingsSchema, registrationSchema } from '../../web-server/controllers/validators/oibus-validation-schema';
import { checkSelectedCertificate } from '../certificate.service';
import { encryptionService } from '../encryption.service';
import { toStoredProxySettings } from '../proxy.utils';
import type { StoreTrustSettings } from '../server-trust.utils';
import {
  retrieveServerIdentityToTrust,
  testConnectionWithServerIdentity,
  toStoreServerTrust,
  trustFormIdentityInStore
} from '../server-trust.utils';
import { isSeenByNewProxy, keepSavedSecret, keepSavedSecretOfUrl, namesAnotherServer } from '../stored-secret.utils';
import { getErrorMessage, getOIBusInfo } from '../utils';
import { OIANALYTICS_IN_CLEAR_WARNING, talksToOIAnalyticsInClear } from '../utils-clear-text';
import {
  applyRemoteCommandPermissions,
  getPartialCommandPermissions,
  toAllowedCommands,
  toCommandPermissions
} from './command-permissions.utils';
import type { OIAnalyticsAccessTokenDTO } from './oianalytics.model';
import type OIAnalyticsClient from './oianalytics-client.service';
import {
  formServerIdentity,
  OIAnalyticsInvalidGrantError,
  OIAnalyticsSigningKeyUnsupportedError,
  toFormRegistration
} from './oianalytics-client.service';
import { generateSigningKeys } from './oianalytics-signing-key.utils';

const CHECK_REGISTRATION_INTERVAL = 10_000;

/** Adds the certificate a server presents to the certificate store as a trusted certificate (see `CertificateService`) */
export type TrustCertificate = (identity: ServerIdentity) => { id: string };

/**
 * Where the registration selects the certificate of the store it validates the certificate of OIAnalytics against: `null`
 * without TLS (an `http://` host), where no certificate is validated
 */
const toRegistrationTrustSettings = (registration: { host: string }): StoreTrustSettings | null =>
  usesTls(registration.host)
    ? {
        values: registration as unknown as Record<string, unknown>,
        entryKey: 'trustedCertificateId',
        withValidation: true
      }
    : null;

/**
 * The registration settings validate the certificate of OIAnalytics against the certificate trusted in their form (see
 * `RegistrationSettingsCommandDTO.serverTrust`), added to the certificate store
 */
const trustFormCertificate = (command: RegistrationSettingsCommandDTO, trustCertificate: TrustCertificate): void => {
  trustFormIdentityInStore(toRegistrationTrustSettings(command), command.serverTrust, trustCertificate);
  delete command.serverTrust;
};
const TOKEN_RENEWAL_INTERVAL = 60_000;
// The access token is renewed when it expires in less than this delay
const TOKEN_RENEWAL_MARGIN_MS = 10 * 60_000;
// The key pair with which OIAnalytics encrypts the secrets it sends is replaced after this delay
const CIPHER_KEY_VALIDITY_DAYS = 90;

/**
 * Encrypt the access token issued by OIAnalytics, and compute its expiration date from its lifetime: OIAnalytics gives a
 * lifetime rather than a date so that the clock of OIBus doesn't need to match its own.
 * An OIAnalytics which does not know the signing key of OIBus yet gives a long-lived access token, without lifetime.
 */
export const toRegistrationToken = ({
  accessToken,
  accessTokenExpiresIn
}: Pick<OIAnalyticsAccessTokenDTO, 'accessToken'> & Partial<OIAnalyticsAccessTokenDTO>): OIAnalyticsRegistrationToken => ({
  token: encryptionService.encryptText(accessToken),
  tokenExpirationDate: accessTokenExpiresIn ? DateTime.now().toUTC().plus({ seconds: accessTokenExpiresIn }).toISO()! : null
});

const getNextCipherKeyRotationDate = (): string => DateTime.now().toUTC().plus({ days: CIPHER_KEY_VALIDITY_DAYS }).toISO()!;

/**
 * The private keys to decrypt the secrets OIAnalytics sends: the current one, then the one replaced by the last key
 * rotation, with which OIAnalytics may still have encrypted secrets before it received the new public key
 */
export const getPrivateCipherKeys = (registration: OIAnalyticsRegistration): Array<string> =>
  [registration.privateCipherKey, registration.previousPrivateCipherKey]
    .filter((key): key is string => !!key)
    .map(key => encryptionService.decryptText(key));

/**
 * Generate the RSA key pair with which OIAnalytics encrypts the secrets it sends, asynchronously to avoid blocking the
 * event loop
 */
const generateCipherKeys = (): Promise<{ publicKey: string; privateKey: string }> =>
  new Promise((resolve, reject) =>
    crypto.generateKeyPair(
      'rsa',
      {
        modulusLength: 4096,
        publicKeyEncoding: {
          type: 'spki', // Recommended format for a public key
          format: 'pem' // Output format for the key
        },
        privateKeyEncoding: {
          type: 'pkcs8', // Recommended format for a private key
          format: 'pem' // Output format for the key
        }
      },
      (err, publicKey, privateKey) => {
        if (err) reject(err);
        else resolve({ publicKey, privateKey });
      }
    )
  );

export default class OIAnalyticsRegistrationService {
  private intervalCheckRegistration: NodeJS.Timeout | null = null;
  private ongoingCheckRegistration = false;
  private intervalTokenRenewal: NodeJS.Timeout | null = null;
  private ongoingTokenRenewal: Promise<void> | null = null;
  public registrationEvent: EventEmitter = new EventEmitter(); // Used to trigger logger on (un)registration

  protected readonly validator: JoiValidator;
  private oIAnalyticsClient: OIAnalyticsClient;
  private oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository;
  private engineRepository: EngineRepository;
  private certificateRepository: CertificateRepository;
  private logger: ILogger;

  constructor(
    validator: JoiValidator,
    oIAnalyticsClient: OIAnalyticsClient,
    oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository,
    engineRepository: EngineRepository,
    certificateRepository: CertificateRepository,
    logger: ILogger
  ) {
    this.validator = validator;
    this.oIAnalyticsClient = oIAnalyticsClient;
    this.oIAnalyticsRegistrationRepository = oIAnalyticsRegistrationRepository;
    this.engineRepository = engineRepository;
    this.certificateRepository = certificateRepository;
    this.logger = logger;
  }

  start() {
    const registrationSettings = this.oIAnalyticsRegistrationRepository.get()!;
    if (talksToOIAnalyticsInClear(registrationSettings)) {
      this.logger.warn(OIANALYTICS_IN_CLEAR_WARNING);
    }
    if (registrationSettings.checkUrl && registrationSettings.status === 'PENDING') {
      this.intervalCheckRegistration = setInterval(this.checkRegistration.bind(this), CHECK_REGISTRATION_INTERVAL);
    }
    // The token is only renewed when registered: the interval runs whatever the status, to keep it up to date whenever OIBus
    // gets registered
    if (!this.intervalTokenRenewal) {
      this.intervalTokenRenewal = setInterval(this.renewTokenIfNeeded.bind(this), TOKEN_RENEWAL_INTERVAL);
    }
    this.renewTokenIfNeeded();
  }

  /**
   * The proxy of the form, as it is saved (see `toStoredProxySettings`): its password encrypted, the saved settings the form
   * leaves out kept, and the trusted certificate an `https://` proxy is validated against checked, as the connectors check
   * theirs
   */
  private toSavedProxy(proxy: ProxySettings, current: OIAnalyticsRegistration): Required<ProxySettings> {
    const saved = toStoredProxySettings(withProxyPassword(proxy, current), current.proxy);
    if (saved.trustedCertificateId) {
      checkSelectedCertificate(this.certificateRepository, saved.trustedCertificateId, 'trust', 'The proxy of the registration');
    }
    return saved;
  }

  getRegistrationSettings(): OIAnalyticsRegistration {
    const registrationSettings = this.oIAnalyticsRegistrationRepository.get();
    if (!registrationSettings) {
      throw new NotFoundError('Registration settings not found');
    }
    return registrationSettings;
  }

  /**
   * First step, the user wants to register: the service try to reach OIAnalytics to send
   * the activation code. On success, it runs an interval to regularly check if it has been accepted on OIAnalytics
   */
  async register(command: RegistrationSettingsCommandDTO, updatedBy: string, trustCertificate: TrustCertificate): Promise<void> {
    await this.validator.validate(registrationSchema, command);
    const engineSettings = this.engineRepository.get()!;

    const registrationSettings = this.oIAnalyticsRegistrationRepository.get()!;
    const proxy = this.toSavedProxy(command.proxy, registrationSettings);
    // the requests to OIAnalytics go through the proxy as it is saved
    command.proxy = proxy;

    command.apiGatewayHeaderValue = toSavedHeaderValue(command, registrationSettings);

    const oibusInfo = getOIBusInfo(engineSettings);
    const { publicKey, privateKey } = await generateCipherKeys();
    const signingKeys = await generateSigningKeys();

    const result = await this.oIAnalyticsClient.register(command, oibusInfo, publicKey, signingKeys.publicKey);
    trustFormCertificate(command, trustCertificate);
    this.oIAnalyticsRegistrationRepository.register(
      toRegistrationEditCommand(command, proxy),
      result.activationCode,
      result.redirectUrl,
      result.expirationDate,
      publicKey,
      encryptionService.encryptText(privateKey),
      signingKeys,
      updatedBy
    );
    if (talksToOIAnalyticsInClear({ status: 'PENDING', host: command.host })) {
      this.logger.warn(OIANALYTICS_IN_CLEAR_WARNING);
    }
    if (!this.intervalCheckRegistration) {
      this.intervalCheckRegistration = setInterval(this.checkRegistration.bind(this), CHECK_REGISTRATION_INTERVAL);
    }
  }

  /**
   * The second step of the registration: once the activation code has been sent to OIAnalytics, OIBus
   * regularly checks if it has been accepted by the user on OIAnalytics
   */
  async checkRegistration(): Promise<void> {
    if (this.ongoingCheckRegistration) {
      this.logger.trace(`On going registration check`);
      return;
    }
    const registrationSettings = this.oIAnalyticsRegistrationRepository.get()!;
    this.ongoingCheckRegistration = true;
    try {
      const result = await this.oIAnalyticsClient.checkRegistration(registrationSettings);
      if (!this.isSamePendingRegistration(registrationSettings)) {
        this.logger.debug('Registration check ignored: OIBus was unregistered or registered again meanwhile');
      } else if (result.status !== 'COMPLETED') {
        this.logger.warn(`Registration not completed. Status: ${result.status}`);
      } else {
        const token = toRegistrationToken({ ...result, accessToken: result.accessToken! });
        this.oIAnalyticsRegistrationRepository.activate(
          DateTime.now().toUTC().toISO()!,
          token,
          // an OIAnalytics which does not know the signing key can't receive another public key: the rotation starts once it does
          token.tokenExpirationDate ? getNextCipherKeyRotationDate() : null
        );
        if (this.intervalCheckRegistration) {
          clearInterval(this.intervalCheckRegistration);
          this.intervalCheckRegistration = null;
        }
        this.logger.info(`OIBus registered on ${registrationSettings.host}`);
        this.registrationEvent.emit('updated'); // used to update logger and other oianalytics services
      }
    } catch (error: unknown) {
      this.logger.error(`Error while checking registration: ${getErrorMessage(error)}`);
    }
    this.ongoingCheckRegistration = false;
  }

  /**
   * Renew the access token when it is about to expire, with a request signed with the signing key of OIBus. A registration
   * made by an OIBus 3.x has a long-lived token and no signing key: OIBus first exchanges its token, registering its key.
   * The cipher key pair is replaced when it is due, right before a renewal, which sends the new public key to OIAnalytics
   * (each renewal sends the current one).
   * Only one renewal runs at a time: a call during a renewal waits for it.
   */
  renewTokenIfNeeded(): Promise<void> {
    if (!this.ongoingTokenRenewal) {
      this.ongoingTokenRenewal = this.renewToken().finally(() => {
        this.ongoingTokenRenewal = null;
      });
    }
    return this.ongoingTokenRenewal;
  }

  private async renewToken(): Promise<void> {
    let registration = this.oIAnalyticsRegistrationRepository.get()!;
    if (registration.status !== 'REGISTERED') return;
    const exchange = !registration.tokenExpirationDate || !registration.privateSigningKey;
    const tokenValidityMs = exchange ? 0 : DateTime.fromISO(registration.tokenExpirationDate!).toMillis() - DateTime.now().toMillis();
    // OIAnalytics only receives a new public cipher key with a signed request, and only one previous private key is kept: the
    // keys are replaced while the access token is valid, which proves that OIAnalytics received the current public key. An
    // OIBus offline for months would otherwise lose the private key of the public one OIAnalytics still uses.
    const rotateKeys =
      tokenValidityMs > 0 &&
      (!registration.cipherKeyRotationDate || DateTime.fromISO(registration.cipherKeyRotationDate) <= DateTime.now());
    if (!exchange && !rotateKeys && tokenValidityMs > TOKEN_RENEWAL_MARGIN_MS) {
      return;
    }

    if (rotateKeys) {
      try {
        registration = await this.rotateCipherKeys(registration);
      } catch (error: unknown) {
        // the token must be renewed anyway: the rotation is retried at the next renewal
        this.logger.warn(`Could not replace the OIAnalytics cipher keys, retrying later: ${getErrorMessage(error)}`);
      }
    }
    try {
      if (!registration.privateSigningKey) {
        registration = await this.createSigningKeys(registration);
      }
      const token = toRegistrationToken(
        exchange ? await this.oIAnalyticsClient.exchangeToken(registration) : await this.oIAnalyticsClient.requestAccessToken(registration)
      );
      if (!this.isSameRegistration(registration)) return;
      this.oIAnalyticsRegistrationRepository.updateToken(token);
      this.logger.debug(exchange ? 'OIAnalytics long-lived token exchanged for a short-lived one' : 'OIAnalytics access token renewed');
    } catch (error: unknown) {
      if (!this.isSameRegistration(registration)) return;
      if (error instanceof OIAnalyticsInvalidGrantError) {
        this.logger.error(
          `OIAnalytics refused to renew the access token of OIBus: its credentials were revoked. OIBus must be registered again. ${getErrorMessage(error)}`
        );
        this.unregister();
      } else if (error instanceof OIAnalyticsSigningKeyUnsupportedError) {
        // the OIAnalytics instance has not been upgraded yet: the long-lived token keeps working
        this.logger.trace(`OIAnalytics does not know the signing keys yet, keeping the long-lived token: ${getErrorMessage(error)}`);
      } else {
        this.logger.warn(`Could not renew the OIAnalytics access token, retrying later: ${getErrorMessage(error)}`);
      }
    }
  }

  /**
   * Create the signing keys of a registration made by an OIBus 3.x. They are saved before OIAnalytics receives the public
   * one: if its answer is lost, OIBus registers the same key again.
   */
  private async createSigningKeys(registration: OIAnalyticsRegistration): Promise<OIAnalyticsRegistration> {
    const signingKeys = await generateSigningKeys();
    if (!this.isSameRegistration(registration)) {
      throw new Error('The registration changed');
    }
    this.oIAnalyticsRegistrationRepository.updateSigningKeys(signingKeys);
    return this.oIAnalyticsRegistrationRepository.get()!;
  }

  /**
   * Replace the cipher key pair, before the renewal which sends the new public key to OIAnalytics. If the renewal fails,
   * the next one sends it: meanwhile, the secrets encrypted with the former public key are decrypted with the previous
   * private key.
   */
  private async rotateCipherKeys(registration: OIAnalyticsRegistration): Promise<OIAnalyticsRegistration> {
    const { publicKey, privateKey } = await generateCipherKeys();
    if (!this.isSameRegistration(registration)) return registration;
    this.oIAnalyticsRegistrationRepository.rotateKeys(publicKey, encryptionService.encryptText(privateKey), getNextCipherKeyRotationDate());
    this.logger.info('OIAnalytics cipher keys replaced');
    return this.oIAnalyticsRegistrationRepository.get()!;
  }

  /**
   * Whether the registration being checked is still the one waiting for an approval: OIBus may have been unregistered or
   * registered again meanwhile. The token OIAnalytics issued would then not match the signing key of the new registration.
   */
  private isSamePendingRegistration(registration: OIAnalyticsRegistration): boolean {
    const current = this.oIAnalyticsRegistrationRepository.get()!;
    return current.status === 'PENDING' && current.checkUrl === registration.checkUrl;
  }

  /**
   * Whether the registration is still the one whose token was being renewed: OIBus may have been unregistered or
   * registered again meanwhile, in which case the renewal outcome is ignored
   */
  private isSameRegistration(registration: OIAnalyticsRegistration): boolean {
    const current = this.oIAnalyticsRegistrationRepository.get()!;
    return (
      current.status === 'REGISTERED' &&
      current.token === registration.token &&
      current.privateSigningKey === registration.privateSigningKey
    );
  }

  async editRegistrationSettings(
    command: RegistrationSettingsCommandDTO,
    updatedBy: string,
    trustCertificate: TrustCertificate | null = null
  ): Promise<void> {
    await this.validator.validate(registrationSchema, command);
    const currentRegistration = this.oIAnalyticsRegistrationRepository.get()!;
    // the host is not edited: the certificate of OIAnalytics is validated as it is reached now
    command.host = currentRegistration.host;
    if (trustCertificate) {
      trustFormCertificate(command, trustCertificate);
    }

    const proxy = this.toSavedProxy(command.proxy, currentRegistration);
    // the requests to OIAnalytics go through the proxy as it is saved
    command.proxy = proxy;
    command.apiGatewayHeaderValue = toSavedHeaderValue(command, currentRegistration);
    this.oIAnalyticsRegistrationRepository.update(toRegistrationEditCommand(command, proxy), updatedBy);
    this.registrationEvent.emit('updated');
  }

  /**
   * Applies the registration settings OIAnalytics sends: its intervals, and the permissions it revokes. OIAnalytics can only
   * revoke a permission, never grant it, and only the commands of the permissions it revokes are forbidden.
   */
  async updateFromOIAnalytics(settings: {
    commandRefreshInterval: number;
    commandRetryInterval: number;
    messageRetryInterval: number;
    commandPermissions: RegistrationCommandPermissions;
  }): Promise<void> {
    // Only the fields applied are validated and used: OIAnalytics may send others, ignored
    const applied = {
      commandRefreshInterval: settings.commandRefreshInterval,
      commandRetryInterval: settings.commandRetryInterval,
      messageRetryInterval: settings.messageRetryInterval,
      commandPermissions: Object.fromEntries(
        COMMAND_PERMISSIONS.map(permission => [permission, settings.commandPermissions?.[permission]])
      ) as Record<CommandPermission, boolean>
    };
    await this.validator.validate(oianalyticsRegistrationSettingsSchema, applied);
    const current = this.oIAnalyticsRegistrationRepository.get()!;
    const command: OIAnalyticsRegistrationEditCommand = {
      host: current.host,
      proxy: current.proxy,
      useApiGateway: current.useApiGateway,
      apiGatewayHeaderKey: current.apiGatewayHeaderKey,
      apiGatewayHeaderValue: current.apiGatewayHeaderValue,
      apiGatewayBaseEndpoint: current.apiGatewayBaseEndpoint,
      certificateValidation: current.certificateValidation,
      trustedCertificateId: current.trustedCertificateId,
      commandRefreshInterval: applied.commandRefreshInterval,
      commandRetryInterval: applied.commandRetryInterval,
      messageRetryInterval: applied.messageRetryInterval,
      allowedCommands: applyRemoteCommandPermissions(current.allowedCommands, applied.commandPermissions)
    };
    this.oIAnalyticsRegistrationRepository.update(command, 'oianalytics');
    this.registrationEvent.emit('updated');
  }

  /**
   * Tests the connection to OIAnalytics with these settings, after reading the certificate it presents: when it does not
   * validate, the connection is not tested further. With `withServerIdentity` (a client which shows the identity for the
   * user to review and trust it), the result then carries the identity presented; otherwise the test fails.
   */
  async testConnection(tested: RegistrationSettingsCommandDTO, withServerIdentity = false): Promise<OIBusConnectionTestResult> {
    await this.validator.validate(registrationSchema, tested);

    // When registering for the first time (PENDING status), accept 401 as success
    // because the token hasn't been retrieved yet
    const currentRegistration = this.oIAnalyticsRegistrationRepository.get()!;
    const accept401AsSuccess = currentRegistration.status !== 'REGISTERED' || !currentRegistration.token;
    // the secrets are tested as they are saved: encrypted, the saved ones when the form leaves them empty
    const command: RegistrationSettingsCommandDTO = {
      ...tested,
      proxy: withProxyPassword(tested.proxy, currentRegistration),
      apiGatewayHeaderValue: toSavedHeaderValue(tested, currentRegistration)
    };

    let presented: PresentedServerIdentity | null = null;
    return await testConnectionWithServerIdentity(
      {
        retrieveServerIdentity: async () => {
          presented = await this.oIAnalyticsClient.retrieveServerIdentity(toFormRegistration(command), formServerIdentity(command));
          return presented?.identity ?? null;
        },
        getServerIdentityTrustStatus: identity => (presented?.identity.fingerprint === identity.fingerprint ? presented.status : 'unknown'),
        testConnection: async () => {
          await this.oIAnalyticsClient.testConnection(command, accept401AsSuccess);
          return { items: [] };
        }
      },
      withServerIdentity
    );
  }

  /** The identity OIAnalytics presented at the last connection refused, `null` when the last connection was not refused */
  get pendingServerIdentity(): PresentedServerIdentity | null {
    return this.oIAnalyticsClient.pendingServerIdentity;
  }

  /**
   * The trust of the registration in the identity of OIAnalytics: the certificate of the store it validates the certificate
   * of OIAnalytics against, and the identity OIAnalytics presented at the last request refused
   */
  getServerTrustState(): ServerTrustState {
    const registration = this.getRegistrationSettings();
    return {
      ...toStoreServerTrust(toRegistrationTrustSettings(registration), certificateId => this.certificateRepository.findById(certificateId)),
      pending: this.pendingServerIdentity
    };
  }

  /**
   * The identity OIAnalytics presents now with the saved settings, and whether it validates, without sending anything.
   * `null` without TLS (an `http://` host).
   */
  async retrieveServerIdentity(): Promise<PresentedServerIdentity | null> {
    return await this.oIAnalyticsClient.retrieveServerIdentity(this.getRegistrationSettings());
  }

  /**
   * Trusts the certificate OIAnalytics presents, when its fingerprint is the one the user reviewed: it is added to the
   * certificate store (see `trustCertificate`) and the registration validates the certificate of OIAnalytics against it
   */
  async trustServerIdentity(fingerprint: string, trustedBy: string, trustCertificate: TrustCertificate): Promise<void> {
    const registration = this.getRegistrationSettings();
    const identity = await retrieveServerIdentityToTrust(
      { retrieveServerIdentity: async () => (await this.oIAnalyticsClient.retrieveServerIdentity(registration))?.identity ?? null },
      fingerprint
    );
    if (identity.type !== 'x509' || !(identity.details as X509ServerIdentityDetails).certificate) {
      throw new OIBusValidationError('OIAnalytics does not present a certificate to trust');
    }
    this.oIAnalyticsRegistrationRepository.trustCertificate(trustCertificate(identity).id, trustedBy);
    this.registrationEvent.emit('updated');
    this.logger.info(`Identity of OIAnalytics ${identity.fingerprint} trusted by "${trustedBy}"`);
  }

  unregister(): void {
    this.oIAnalyticsRegistrationRepository.unregister();
    // no request is sent to OIAnalytics anymore: the identity it presented no longer awaits a review
    this.oIAnalyticsClient.forgetPendingServerIdentity();
    if (this.intervalCheckRegistration) {
      clearInterval(this.intervalCheckRegistration);
      this.intervalCheckRegistration = null;
    }
    this.registrationEvent.emit('updated');
  }

  stop() {
    if (this.intervalCheckRegistration) {
      clearInterval(this.intervalCheckRegistration);
      this.intervalCheckRegistration = null;
    }
    if (this.intervalTokenRenewal) {
      clearInterval(this.intervalTokenRenewal);
      this.intervalTokenRenewal = null;
    }

    this.registrationEvent.removeAllListeners();
  }
}

export const toOIAnalyticsRegistrationDTO = (registration: OIAnalyticsRegistration, getUserInfo: GetUserInfo): RegistrationSettingsDTO => {
  return {
    id: registration.id,
    createdBy: getUserInfo(registration.createdBy),
    updatedBy: getUserInfo(registration.updatedBy),
    createdAt: registration.createdAt,
    updatedAt: registration.updatedAt,
    host: registration.host,
    activationCode: registration.activationCode,
    status: registration.status,
    activationDate: registration.activationDate,
    activationExpirationDate: registration.activationExpirationDate,
    checkUrl: registration.checkUrl,
    proxy: { ...registration.proxy, password: '' },
    useApiGateway: registration.useApiGateway,
    apiGatewayHeaderKey: registration.apiGatewayHeaderKey,
    apiGatewayBaseEndpoint: registration.apiGatewayBaseEndpoint,
    certificateValidation: registration.certificateValidation,
    trustedCertificateId: registration.trustedCertificateId,
    commandRefreshInterval: registration.commandRefreshInterval,
    commandRetryInterval: registration.commandRetryInterval,
    messageRetryInterval: registration.messageRetryInterval,
    commandPermissions: toCommandPermissions(registration.allowedCommands),
    partialCommandPermissions: getPartialCommandPermissions(registration.allowedCommands)
  };
};

/**
 * The registration settings to save: the permissions granted to OIAnalytics apply to all their commands. Without TLS (an
 * `http://` host), no certificate is validated: none is selected.
 * @param proxy the proxy as it is saved (see `toSavedProxy`)
 */
const toRegistrationEditCommand = (
  command: RegistrationSettingsCommandDTO,
  proxy: Required<ProxySettings>
): OIAnalyticsRegistrationEditCommand => {
  const { commandPermissions, serverTrust: _serverTrust, ...settings } = command;
  const tlsSettings = usesTls(command.host) ? {} : { certificateValidation: 'standard' as const, trustedCertificateId: null };
  return {
    ...settings,
    ...tlsSettings,
    proxy,
    allowedCommands: toAllowedCommands(commandPermissions)
  };
};

/**
 * The proxy of the form, as it is saved and tested: its password encrypted, the saved one when the form leaves it empty, for
 * the proxy it was saved for only
 */
const withProxyPassword = (proxy: ProxySettings, current: OIAnalyticsRegistration): ProxySettings => ({
  ...proxy,
  password: proxy.password
    ? encryptionService.encryptText(proxy.password)
    : keepSavedSecretOfUrl('password', current.proxy.password, proxy.url, current.proxy.url, proxy.enabled && !!proxy.username)
});

/**
 * The value of the API gateway header of the form, as it is saved and tested: encrypted, the saved one when the form leaves
 * it empty, for the host it was saved for only, and unless a new proxy would see it (an `http://` host)
 */
const toSavedHeaderValue = (command: RegistrationSettingsCommandDTO, current: OIAnalyticsRegistration): string | null =>
  command.apiGatewayHeaderValue
    ? encryptionService.encryptText(command.apiGatewayHeaderValue)
    : keepSavedSecret(
        'apiGatewayHeaderValue',
        current.apiGatewayHeaderValue,
        namesAnotherServer('url', command.host, current.host) || isSeenByNewProxy(command.host, command.proxy, current.proxy),
        command.useApiGateway
      );

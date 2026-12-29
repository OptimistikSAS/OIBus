import type { Database } from 'better-sqlite3';

import type { Instant } from '../../../shared/model/common/types';
import type { ProxyCertificateValidation, ProxySettings } from '../../../shared/model/connector/proxy.model';
import { DEFAULT_PROXY_SETTINGS } from '../../../shared/model/connector/proxy.model';
import type { RegistrationStatus } from '../../../shared/model/domain/engine.model';
import type { ServerCertificateValidation } from '../../../shared/model/domain/server-identity.model';
import type { OIBusCommandType } from '../../../shared/model/oia/command.model';
import { OIBUS_COMMAND_TYPES } from '../../../shared/model/oia/command.model';

import type {
  OIAnalyticsRegistration,
  OIAnalyticsRegistrationEditCommand,
  OIAnalyticsRegistrationToken,
  OIAnalyticsSigningKeys
} from '../../model/oianalytics-registration.model';
import type AuditService from '../../service/audit.service';
import { redactAuditSnapshots } from '../../service/audit.service';
import { getAllowedNewCommands, toAllowedCommands } from '../../service/oia/command-permissions.utils';
import { generateRandomId } from '../../service/utils';

const REGISTRATIONS_TABLE = 'registrations';

const COMMAND_PERMISSIONS_TABLE = 'registration_command_permissions';

/** The columns of the proxy of the registration, in the order of `toProxyColumnValues` */
const PROXY_COLUMNS = [
  'use_proxy',
  'proxy_url',
  'proxy_username',
  'proxy_password',
  'proxy_certificate_validation',
  'proxy_trusted_certificate_id'
];

const toProxyColumnValues = (proxy: Required<ProxySettings>): Array<string | number | null> => [
  +proxy.enabled,
  proxy.url,
  proxy.username,
  proxy.password,
  proxy.certificateValidation,
  proxy.trustedCertificateId
];

export default class OIAnalyticsRegistrationRepository {
  private readonly database: Database;
  private readonly auditService: AuditService;

  constructor(database: Database, auditService: AuditService) {
    this.database = database;
    this.auditService = auditService;
    this.createDefault({
      host: '',
      proxy: { ...DEFAULT_PROXY_SETTINGS },
      certificateValidation: 'standard',
      trustedCertificateId: null,
      useApiGateway: false,
      apiGatewayHeaderKey: null,
      apiGatewayHeaderValue: null,
      apiGatewayBaseEndpoint: null,
      commandRefreshInterval: 60,
      commandRetryInterval: 5,
      messageRetryInterval: 5,
      allowedCommands: toAllowedCommands({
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
      })
    });
    this.addNewCommands();
  }

  get(): OIAnalyticsRegistration | null {
    const query =
      `SELECT id, host, token, token_expiration_date, signing_public_key, signing_private_key, public_key, private_key, previous_private_key, cipher_key_rotation_date, activation_code, status, activation_date, check_url, ` +
      `activation_expiration_date, use_proxy, proxy_url, proxy_username, proxy_password, proxy_certificate_validation, proxy_trusted_certificate_id, certificate_validation, trusted_certificate_id, use_api_gateway, api_gateway_header_key, api_gateway_header_value, api_gateway_base_endpoint, ` +
      `command_refresh_interval, command_retry_interval, message_retry_interval, ` +
      `created_by, updated_by, created_at, updated_at ` +
      `FROM ${REGISTRATIONS_TABLE};`;
    const results = this.database.prepare(query).all();

    if (results.length > 0) {
      return this.toOIAnalyticsRegistration(results[0] as Record<string, string | number>);
    } else {
      return null;
    }
  }

  /**
   * After OIAnalytics confirm the creation of a registration, answering with the activation code, the
   * check URL, and the expiration date, we store this information in OIBus
   * Next step is for the user to enter the activation code in OIAnalytics
   * OIBus regularly checks if the activation code has been entered
   * Once the activation code entered in OIAnalytics, it goes into the activate method
   */
  register(
    command: OIAnalyticsRegistrationEditCommand,
    activationCode: string,
    checkUrl: string,
    expirationDate: Instant,
    publicKey: string,
    privateKey: string,
    signingKeys: OIAnalyticsSigningKeys,
    updatedBy: string
  ): void {
    const query =
      `UPDATE ${REGISTRATIONS_TABLE} SET host = ?, status = 'PENDING', token = '', token_expiration_date = NULL, activation_code = ?, ` +
      `check_url = ?, activation_expiration_date = ?, ${PROXY_COLUMNS.map(column => `${column} = ?`).join(', ')}, ` +
      `use_api_gateway = ?, api_gateway_header_key = ?, api_gateway_header_value = ?, api_gateway_base_endpoint = ?,` +
      `certificate_validation = ?, trusted_certificate_id = ?, public_key = ?, private_key = ?, previous_private_key = NULL, cipher_key_rotation_date = NULL, signing_public_key = ?, signing_private_key = ?, command_refresh_interval = ?, command_retry_interval = ?, message_retry_interval = ?, ` +
      `updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`;
    const registrationId = this.get()!.id;
    this.database.transaction(() => {
      this.database
        .prepare(query)
        .run(
          command.host,
          activationCode,
          checkUrl,
          expirationDate,
          ...toProxyColumnValues(command.proxy),
          +command.useApiGateway,
          command.apiGatewayHeaderKey,
          command.apiGatewayHeaderValue,
          command.apiGatewayBaseEndpoint,
          command.certificateValidation,
          command.trustedCertificateId,
          publicKey,
          privateKey,
          signingKeys.publicKey,
          signingKeys.privateKey,
          command.commandRefreshInterval,
          command.commandRetryInterval,
          command.messageRetryInterval,
          updatedBy
        );
      this.saveAllowedCommands(registrationId, command.allowedCommands);
    })();
  }

  /**
   * When OIBus has an answer from OIAnalytics saying that the user correctly entered the activation code,
   * OIAnalytics also answer with the access token that can be used to authenticate to OIAnalytics to send data, logs, settings etc.
   * @param cipherKeyRotationDate when the cipher key pair generated for the registration must be replaced
   */
  activate(activationDate: Instant, token: OIAnalyticsRegistrationToken, cipherKeyRotationDate: Instant | null) {
    const query =
      `UPDATE ${REGISTRATIONS_TABLE} SET status = 'REGISTERED', activation_expiration_date = '', activation_code = '', check_url = '', activation_date = ?, ` +
      `token = ?, token_expiration_date = ?, cipher_key_rotation_date = ? ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`;
    this.database
      .prepare(query)
      .run(activationDate, token.token, token.tokenExpirationDate, cipherKeyRotationDate);
  }

  /**
   * Store the access token OIAnalytics issued to replace the current one
   */
  updateToken(token: OIAnalyticsRegistrationToken): void {
    const query = `UPDATE ${REGISTRATIONS_TABLE} SET token = ?, token_expiration_date = ? WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`;
    this.database.prepare(query).run(token.token, token.tokenExpirationDate);
  }

  /**
   * Store the signing keys of a registration made by an OIBus 3.x, which has none. Like for the token, no user is involved.
   */
  updateSigningKeys(signingKeys: OIAnalyticsSigningKeys): void {
    const query =
      `UPDATE ${REGISTRATIONS_TABLE} SET signing_public_key = ?, signing_private_key = ? ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`;
    this.database.prepare(query).run(signingKeys.publicKey, signingKeys.privateKey);
  }

  unregister() {
    const query =
      `UPDATE ${REGISTRATIONS_TABLE} SET status = 'NOT_REGISTERED', activation_expiration_date = '', check_url = '', activation_date = '', activation_code = '', ` +
      `token = '', token_expiration_date = NULL, signing_public_key = NULL, signing_private_key = NULL WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`;
    this.database.prepare(query).run();
  }

  update(command: Omit<OIAnalyticsRegistrationEditCommand, 'host'>, updatedBy: string): void {
    const before = this.get();
    const query =
      `UPDATE ${REGISTRATIONS_TABLE} SET ` +
      `${PROXY_COLUMNS.map(column => `${column} = ?`).join(', ')}, use_api_gateway = ?, api_gateway_header_key = ?, api_gateway_header_value = ?, api_gateway_base_endpoint = ?, ` +
      `certificate_validation = ?, trusted_certificate_id = ?, ` +
      `command_refresh_interval = ?, command_retry_interval = ?, message_retry_interval = ?, ` +
      `updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`;
    this.database.transaction(() => {
      this.database
        .prepare(query)
        .run(
          ...toProxyColumnValues(command.proxy),
          +command.useApiGateway,
          command.apiGatewayHeaderKey,
          command.apiGatewayHeaderValue,
          command.apiGatewayBaseEndpoint,
          command.certificateValidation,
          command.trustedCertificateId,
          command.commandRefreshInterval,
          command.commandRetryInterval,
          command.messageRetryInterval,
          updatedBy
        );
      this.saveAllowedCommands(before!.id, command.allowedCommands);
    })();
    const after = this.get();
    this.auditService.record(
      'oianalytics_registration',
      after!.id,
      'UPDATE',
      ...redactAuditSnapshots(before, after, r => this.redact(r)),
      updatedBy
    );
  }

  /**
   * Validates the certificate of OIAnalytics against a trusted certificate of the store, from now on
   */
  trustCertificate(certificateId: string, updatedBy: string): void {
    const before = this.get();
    const trust = `certificate_validation = 'trusted', trusted_certificate_id = ?`;
    const where = `WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`;
    this.database
      .prepare(`UPDATE ${REGISTRATIONS_TABLE} SET ${trust}, updated_by = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now') ${where}`)
      .run(certificateId, updatedBy);

    const after = this.get();
    this.auditService.record(
      'oianalytics_registration',
      after!.id,
      'UPDATE',
      ...redactAuditSnapshots(before, after, r => this.redact(r)),
      updatedBy
    );
  }

  /**
   * The host name of OIAnalytics and the fingerprints (and the ones of their keys) of the certification authorities of the
   * chain it presented at the last connection of the registration, kept across restarts (see `setReachedAuthorities`)
   */
  getReachedAuthorities(): { host: string; authorities: Array<string> } | null {
    const result = this.database
      .prepare(`SELECT reached_authorities FROM ${REGISTRATIONS_TABLE} WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`)
      .get() as { reached_authorities: string | null } | undefined;
    return result?.reached_authorities ? JSON.parse(result.reached_authorities) : null;
  }

  setReachedAuthorities(reached: { host: string; authorities: Array<string> }): void {
    this.database
      .prepare(`UPDATE ${REGISTRATIONS_TABLE} SET reached_authorities = ? WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`)
      .run(JSON.stringify(reached));
  }

  /**
   * Replace the key pair, keeping the current private key as the previous one. OIBus rotates its keys by itself, like it
   * renews its tokens: no user is involved, so neither the audit fields nor the audit trail are updated.
   * @param privateKey the new private key, encrypted
   * @param rotationDate when the new key pair must be replaced
   */
  rotateKeys(publicKey: string, privateKey: string, rotationDate: Instant | null): void {
    const query =
      `UPDATE ${REGISTRATIONS_TABLE} SET previous_private_key = private_key, private_key = ?, public_key = ?, cipher_key_rotation_date = ? ` +
      `WHERE rowid=(SELECT MIN(rowid) FROM ${REGISTRATIONS_TABLE});`;
    this.database.prepare(query).run(privateKey, publicKey, rotationDate);
  }

  protected createDefault(command: OIAnalyticsRegistrationEditCommand): void {
    if (this.get()) {
      return;
    }
    const query =
      `INSERT INTO ${REGISTRATIONS_TABLE} (id, host, status, ${PROXY_COLUMNS.join(', ')}, use_api_gateway, api_gateway_header_key, api_gateway_header_value, api_gateway_base_endpoint, ` +
      `certificate_validation, trusted_certificate_id, command_refresh_interval, command_retry_interval, message_retry_interval, ` +
      `created_by, updated_by, created_at, updated_at` +
      `) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));`;
    const id = generateRandomId();
    this.database.transaction(() => {
      this.database
        .prepare(query)
        .run(
          id,
          command.host,
          'NOT_REGISTERED',
          ...toProxyColumnValues(command.proxy),
          +command.useApiGateway,
          command.apiGatewayHeaderKey,
          command.apiGatewayHeaderValue,
          command.apiGatewayBaseEndpoint,
          command.certificateValidation,
          command.trustedCertificateId,
          command.commandRefreshInterval,
          command.commandRetryInterval,
          command.messageRetryInterval,
          'system',
          'system'
        );
      this.saveAllowedCommands(id, command.allowedCommands);
    })();
  }

  /**
   * Stores whether each command is allowed, replacing the stored ones.
   */
  private saveAllowedCommands(registrationId: string, allowedCommands: ReadonlyArray<OIBusCommandType>): void {
    this.database.prepare(`DELETE FROM ${COMMAND_PERMISSIONS_TABLE} WHERE registration_id = ?;`).run(registrationId);
    const insert = this.database.prepare(
      `INSERT INTO ${COMMAND_PERMISSIONS_TABLE} (registration_id, command_type, allowed) VALUES (?, ?, ?);`
    );
    for (const type of OIBUS_COMMAND_TYPES) {
      insert.run(registrationId, type, +allowedCommands.includes(type));
    }
  }

  /**
   * Stores the commands added by an update, not stored yet: a new command is allowed when the stored commands grant every
   * permission it requires. The commands removed by an update are deleted.
   */
  private addNewCommands(): void {
    const registration = this.get();
    if (!registration) {
      return;
    }
    const rows = this.database
      .prepare(`SELECT command_type, allowed FROM ${COMMAND_PERMISSIONS_TABLE} WHERE registration_id = ?;`)
      .all(registration.id) as Array<{ command_type: string; allowed: number }>;
    const storedCommands = rows.map(row => row.command_type);
    if (OIBUS_COMMAND_TYPES.every(type => storedCommands.includes(type)) && storedCommands.length === OIBUS_COMMAND_TYPES.length) {
      return;
    }
    const knownCommands = OIBUS_COMMAND_TYPES.filter(type => storedCommands.includes(type));
    this.database.transaction(() => {
      this.saveAllowedCommands(registration.id, [
        ...registration.allowedCommands,
        ...getAllowedNewCommands(knownCommands, registration.allowedCommands)
      ]);
    })();
  }

  private getAllowedCommands(registrationId: string): Array<OIBusCommandType> {
    const rows = this.database
      .prepare(`SELECT command_type FROM ${COMMAND_PERMISSIONS_TABLE} WHERE registration_id = ? AND allowed = 1;`)
      .all(registrationId) as Array<{ command_type: string }>;
    const allowed = rows.map(row => row.command_type);
    return OIBUS_COMMAND_TYPES.filter(type => allowed.includes(type));
  }

  /**
   * Returns a shallow copy of the registration with the cipher key material redacted, so real key
   * bytes never end up persisted in the audit trail, even for calls that do not touch the keys.
   */
  private redact(registration: OIAnalyticsRegistration | null): Record<string, unknown> | null {
    if (!registration) return null;
    return {
      ...registration,
      publicCipherKey: '',
      privateCipherKey: '',
      previousPrivateCipherKey: '',
      token: '',
      publicSigningKey: '',
      privateSigningKey: '',
      proxy: { ...registration.proxy, password: '' },
      apiGatewayHeaderValue: ''
    };
  }

  private toOIAnalyticsRegistration(result: Record<string, string | number>): OIAnalyticsRegistration {
    return {
      id: result.id as string,
      createdBy: result.created_by as string,
      updatedBy: result.updated_by as string,
      createdAt: result.created_at as string,
      updatedAt: result.updated_at as string,
      host: result.host as string,
      activationCode: result.activation_code as string,
      token: result.token as string,
      tokenExpirationDate: (result.token_expiration_date as string | null) ?? null,
      publicSigningKey: (result.signing_public_key as string | null) ?? null,
      privateSigningKey: (result.signing_private_key as string | null) ?? null,
      publicCipherKey: result.public_key as string,
      privateCipherKey: result.private_key as string,
      previousPrivateCipherKey: (result.previous_private_key as string | null) ?? null,
      cipherKeyRotationDate: (result.cipher_key_rotation_date as string | null) ?? null,
      status: result.status as RegistrationStatus,
      activationDate: result.activation_date as string,
      activationExpirationDate: result.activation_expiration_date as string,
      checkUrl: result.check_url as string,
      proxy: {
        enabled: Boolean(result.use_proxy),
        url: (result.proxy_url as string | null) ?? null,
        username: (result.proxy_username as string | null) ?? null,
        password: (result.proxy_password as string | null) ?? null,
        certificateValidation: result.proxy_certificate_validation as ProxyCertificateValidation,
        trustedCertificateId: (result.proxy_trusted_certificate_id as string | null) ?? null
      },
      useApiGateway: Boolean(result.use_api_gateway),
      apiGatewayHeaderKey: result.api_gateway_header_key as string,
      apiGatewayHeaderValue: result.api_gateway_header_value as string,
      apiGatewayBaseEndpoint: result.api_gateway_base_endpoint as string,
      certificateValidation: result.certificate_validation as ServerCertificateValidation,
      trustedCertificateId: result.trusted_certificate_id as string | null,
      commandRefreshInterval: result.command_refresh_interval as number,
      commandRetryInterval: result.command_retry_interval as number,
      messageRetryInterval: result.message_retry_interval as number,
      allowedCommands: this.getAllowedCommands(result.id as string)
    };
  }
}

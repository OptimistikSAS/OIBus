import type { ServerTrustCommandDTO, ServerTrustDTO } from '../../shared/model/api/server-identity.model';
import type { GetUserInfo } from '../../shared/model/common/types';
import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { ServerIdentityType } from '../../shared/model/connector/server-identity-type.model';
import type { OIBusConnectionTestResult } from '../../shared/model/domain/engine.model';
import type {
  PresentedServerIdentity,
  ServerIdentity,
  ServerIdentityTrustStatus,
  ServerTrust,
  ServerTrustState
} from '../../shared/model/domain/server-identity.model';
import type { ServerTrustStateDTO } from '../../shared/model/internal/server-identity.model';

import { OIBusError } from '../model/engine.model';
import { OIBusValidationError } from '../model/types';
import type CertificateService from './certificate.service';
import type ServerIdentityVerifier from './server-identity-verifier';
import { getErrorMessage } from './utils';
import { describeExpiredCertificate } from './utils-certificate';
import type { TrustedStoreEntry } from './utils-server-identity';
import { describeServerIdentity, sameFingerprint, toTrustedServerIdentity } from './utils-server-identity';
import { getValidityError } from './utils-tls';

/**
 * The identity trusted in the form of a connector tested, explored or discovered (not saved yet): the identity the server
 * presents, when its fingerprint is the one trusted in the form and the settings do not trust it already. `null` otherwise:
 * the connector trusts the entry of the store its settings select. `retrieveServerIdentity` is only called in the first case.
 */
export const resolveFormServerIdentity = async (
  saved: ServerTrust,
  trustedFingerprint: string | null,
  retrieveServerIdentity: () => Promise<ServerIdentity | null>
): Promise<ServerIdentity | null> => {
  if (!trustedFingerprint || sameFingerprint(trustedFingerprint, saved.identity?.fingerprint)) {
    return null;
  }
  const presented = await retrieveServerIdentity();
  return presented && sameFingerprint(presented.fingerprint, trustedFingerprint) ? presented : null;
};

/**
 * Fails when the server is not trusted because of a certificate out of its validity period, telling which one to renew: there
 * is no new identity to review, and trusting the one presented would hide why it is refused
 */
const assertWithinValidity = (presented: ServerIdentity): void => {
  const validityError = getValidityError(presented);
  if (validityError) {
    throw validityError;
  }
};

/**
 * Test the connection to a server, after comparing the identity it presents with the trusted one: when it is not trusted,
 * the connection is not tested further, so that no credential is sent to a server the user has not trusted yet. With
 * `withServerIdentity` (a client which shows the identity for the user to review and trust it), the result then carries the
 * identity presented; otherwise the test fails, so that a client which does not know about it does not take it for a
 * success. It always fails when a certificate out of its validity period is why the server is not trusted.
 */
export const testConnectionWithServerIdentity = async (
  connector: {
    retrieveServerIdentity(): Promise<ServerIdentity | null>;
    getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus;
    testConnection(): Promise<OIBusConnectionTestResult>;
  },
  withServerIdentity: boolean
): Promise<OIBusConnectionTestResult> => {
  const presented = await connector.retrieveServerIdentity();
  if (!presented) {
    return await connector.testConnection();
  }
  const status = connector.getServerIdentityTrustStatus(presented);
  if (status !== 'trusted') {
    assertWithinValidity(presented);
    if (!withServerIdentity) {
      throw new Error(
        `The server presents the ${describeServerIdentity(presented)}, which is ${status === 'changed' ? 'not the trusted one' : 'not trusted'}: the connection was not tested further. Review its identity and trust it to connect`
      );
    }
    return { items: [], serverIdentity: { identity: presented, status } };
  }
  return { ...(await connector.testConnection()), serverIdentity: { identity: presented, status } };
};

/**
 * The identity the server presents and how it compares with the trusted one, without connecting further: no credential
 * is sent. `null` when the connector does not check the identity of its server. Fails when a certificate out of its validity
 * period is why the server is not trusted: there is nothing to review.
 */
export const retrievePresentedServerIdentity = async (connector: {
  retrieveServerIdentity(): Promise<ServerIdentity | null>;
  getServerIdentityTrustStatus(presented: ServerIdentity): ServerIdentityTrustStatus;
}): Promise<PresentedServerIdentity | null> => {
  const presented = await connector.retrieveServerIdentity();
  if (!presented) {
    return null;
  }
  const status = connector.getServerIdentityTrustStatus(presented);
  if (status !== 'trusted') {
    assertWithinValidity(presented);
  }
  return { identity: presented, status };
};

/**
 * The identity presented by the server, checked against the fingerprint a user asked to trust (as a connection test
 * showed it): the server is asked again, so that only the identity it presents is trusted, never details sent by the
 * client.
 */
export const retrieveServerIdentityToTrust = async (
  connector: { retrieveServerIdentity(): Promise<ServerIdentity | null> },
  fingerprint: string
): Promise<ServerIdentity> => {
  const presented = await connector.retrieveServerIdentity();
  if (!presented) {
    throw new OIBusValidationError('The connector does not check the identity of its server with its current settings');
  }
  if (!sameFingerprint(presented.fingerprint, fingerprint)) {
    throw new OIBusValidationError(
      `The server presents the ${describeServerIdentity(presented)}, not the one to trust (${fingerprint}): test the connection again`
    );
  }
  return presented;
};

/** What a connection shared by the South and North connectors needs of its connector, to keep the identity of a server it refuses */
export interface ServerTrustConnector {
  readonly serverIdentityVerifier: Pick<ServerIdentityVerifier, 'refuse'>;
  isServerNotTrusted(): boolean;
  getPendingServerIdentity(): PresentedServerIdentity | null;
}

/**
 * The error of a connection refused because the server is not trusted, telling the user how to trust it, or because a
 * certificate is out of its validity period, telling which one to renew, or the error as it is.
 */
export const toServerNotTrustedError = (
  connector: { isServerNotTrusted(): boolean; getPendingServerIdentity(): { identity: ServerIdentity } | null },
  error: unknown
): unknown => {
  const pending = connector.getPendingServerIdentity();
  if (!connector.isServerNotTrusted() || !pending) {
    return getValidityError(error) ?? error;
  }
  return new Error(
    `The server presents the ${describeServerIdentity(pending.identity)}, which is not trusted: test the connection to review its identity and trust it`
  );
};

/**
 * The error of a connection OIBus presents certificates of the store on, telling which ones have expired: the server refuses
 * them with an unclear code, or just closes the connection. The error as it is when none has. The norths keep their content:
 * the connection cannot work until the certificate is renewed.
 */
export const explainExpiredCertificates = (
  error: unknown,
  certificateIds: Array<string | null | undefined>,
  certificateService: Pick<CertificateService, 'list'>
): unknown => {
  if (!certificateIds.some(Boolean)) {
    return error;
  }
  const expired = certificateService
    .list()
    .filter(certificate => certificateIds.includes(certificate.id))
    .map(describeExpiredCertificate)
    .filter(description => description !== null);
  return expired.length > 0 ? new OIBusError([getErrorMessage(error).replace(/\.$/, ''), ...expired].join('. '), true) : error;
};

export const toServerTrustDTO = (serverTrust: ServerTrust, getUserInfo: GetUserInfo): ServerTrustDTO => ({
  identity: serverTrust.identity ? { ...serverTrust.identity, trustedBy: getUserInfo(serverTrust.identity.trustedBy) } : null
});

export const toServerTrustStateDTO = (state: ServerTrustState, getUserInfo: GetUserInfo): ServerTrustStateDTO => ({
  ...toServerTrustDTO(state, getUserInfo),
  pending: state.pending
});

/** The key of the settings selecting the entry of the store trusted, by the kind of identity of the server */
const TRUSTED_ENTRY_KEYS: Record<ServerIdentityType, 'trustedCertificateId' | 'trustedHostKeyId'> = {
  x509: 'trustedCertificateId',
  'ssh-host-key': 'trustedHostKeyId'
};

/**
 * Where the settings of a connector select the entry of the certificate store it trusts its server with: the object holding
 * it (its settings, or their object attribute named by `serverTrustSettingsKey` while it is enabled), the key of the entry
 * (`trustedCertificateId` for a certificate, `trustedHostKeyId` for the host key of an SSH server), and whether the object
 * also tells how the certificate is validated (`certificateValidation` of the TLS connectors, `standard` trusting no entry).
 */
export interface StoreTrustSettings {
  values: Record<string, unknown>;
  entryKey: 'trustedCertificateId' | 'trustedHostKeyId';
  withValidation: boolean;
}

/**
 * Where the settings of a connector select the entry of the store it trusts (see `StoreTrustSettings`): `null` for a
 * connector which does not check the identity of its server, or when the attribute holding it is disabled (an OIAnalytics
 * connector using the registration of OIBus, whose certificate validation applies).
 */
export const getStoreTrustSettings = (
  manifest: { serverIdentity?: ServerIdentityType; serverTrustSettingsKey?: string; settings: OIBusObjectAttribute },
  settings: object
): StoreTrustSettings | null => {
  if (!manifest.serverIdentity) {
    return null;
  }
  const entryKey = TRUSTED_ENTRY_KEYS[manifest.serverIdentity];
  const key = manifest.serverTrustSettingsKey;
  const values = settings as Record<string, unknown>;
  if (!key) {
    return isEntryEnabled(manifest.settings, values, entryKey)
      ? { values, entryKey, withValidation: hasAttribute(manifest.settings, 'certificateValidation') }
      : null;
  }
  const trustSettings = values[key];
  const attribute = manifest.settings.attributes.find(candidate => candidate.key === key);
  if (!isEnabled(manifest.settings, values, key) || !trustSettings || typeof trustSettings !== 'object' || attribute?.type !== 'object') {
    return null;
  }
  return isEntryEnabled(attribute, trustSettings as Record<string, unknown>, entryKey)
    ? { values: trustSettings as Record<string, unknown>, entryKey, withValidation: hasAttribute(attribute, 'certificateValidation') }
    : null;
};

/** Whether the enabling conditions of the attribute of this key, in this object attribute, hold for these values */
const isEnabled = (object: OIBusObjectAttribute, values: Record<string, unknown>, key: string, ignoredReferral?: string): boolean =>
  object.enablingConditions
    .filter(condition => condition.targetPathFromRoot === key && condition.referralPathFromRoot !== ignoredReferral)
    .every(condition => condition.values.includes(values[condition.referralPathFromRoot] as string | number | boolean | null));

/**
 * Whether the attribute selecting the entry of the store is enabled (OPC UA trusts none with the security mode None), its
 * `certificateValidation` aside: a TLS connector trusting an identity in its form selects the `trusted` validation
 */
const isEntryEnabled = (object: OIBusObjectAttribute, values: Record<string, unknown>, entryKey: string): boolean =>
  isEnabled(object, values, entryKey, 'certificateValidation');

const hasAttribute = (object: OIBusObjectAttribute, key: string): boolean => object.attributes.some(attribute => attribute.key === key);

/** The id of the entry of the store the settings select (see `StoreTrustSettings`), `null` when they trust none */
export const getTrustedEntryId = (trustSettings: StoreTrustSettings | null): string | null => {
  if (!trustSettings || (trustSettings.withValidation && trustSettings.values.certificateValidation !== 'trusted')) {
    return null;
  }
  const entryId = trustSettings.values[trustSettings.entryKey];
  return typeof entryId === 'string' && entryId ? entryId : null;
};

/** The settings selecting this entry of the store (see `StoreTrustSettings`), with the `trusted` validation of a TLS connector */
export const toTrustedEntrySettings = (trustSettings: StoreTrustSettings, entryId: string): Record<string, string> => ({
  ...(trustSettings.withValidation ? { certificateValidation: 'trusted' } : {}),
  [trustSettings.entryKey]: entryId
});

/**
 * The identity trusted in the form of a connector, after a connection test (the certificate or the host key it holds), is
 * added to the store (or the same entry of the store is reused) and selected in its settings (`trustSettings`, see
 * `getStoreTrustSettings`). Without one, the settings keep the entry they select.
 */
export const trustFormIdentityInStore = (
  trustSettings: StoreTrustSettings | null,
  command: ServerTrustCommandDTO | undefined,
  trustIdentity: (identity: ServerIdentity) => { id: string }
): void => {
  if (!command?.identity || !trustSettings) {
    return;
  }
  Object.assign(trustSettings.values, toTrustedEntrySettings(trustSettings, trustIdentity(command.identity).id));
};

/**
 * The trust of a connector in the identity of its server: the entry of the store its settings select, trusted by the user
 * who added it to the store. None when the entry does not exist anymore, or was revoked (the connector refuses to connect).
 */
export const toStoreServerTrust = (
  trustSettings: StoreTrustSettings | null,
  findEntry: (entryId: string) => TrustedStoreEntry | null
): ServerTrust => {
  const entryId = getTrustedEntryId(trustSettings);
  const entry = entryId ? findEntry(entryId) : null;
  return { identity: entry && entry.status !== 'revoked' ? toTrustedServerIdentity(entry) : null };
};

/**
 * The SQL expression (SQLite JSON functions) setting these values (see `toTrustedEntrySettings`) in a JSON column of
 * settings: in the settings themselves, or in their object attribute named by the `serverTrustSettingsKey` of the manifest.
 * The keys are checked, the values are parameters of the expression.
 */
export const toTrustSettingsUpdate = (
  column: string,
  settingsKey: string | undefined,
  values: Record<string, string>
): { expression: string; parameters: Array<string> } => {
  const keys = [...(settingsKey ? [settingsKey] : []), ...Object.keys(values)];
  const invalid = keys.find(key => !/^[A-Za-z][A-Za-z0-9]*$/.test(key));
  if (invalid) {
    throw new Error(`Invalid settings key "${invalid}"`);
  }
  const path = settingsKey ? `$.${settingsKey}` : '$';
  return {
    expression: `json_set(${column}, ${Object.keys(values)
      .map(key => `'${path}.${key}', ?`)
      .join(', ')})`,
    parameters: Object.values(values)
  };
};

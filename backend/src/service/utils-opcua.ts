import crypto from 'node:crypto';
import os from 'node:os';

import { DateTime } from 'luxon';
import type {
  ClientSession,
  DataValue,
  ICertificateStore,
  MessageSecurityMode,
  OPCUAClientOptions,
  StatusCode,
  UserIdentityInfo,
  Variant
} from 'node-opcua';
import {
  AggregateFunction,
  DataType,
  HistoryReadRequest,
  InMemoryCertificateKeyPairProvider,
  InMemoryCertificateStore,
  OPCUAClient,
  ReadProcessedDetails,
  ReadRawModifiedDetails,
  StatusCodes,
  TimestampsToReturn,
  UserTokenType
} from 'node-opcua';
import type { Certificate } from 'node-opcua-crypto';
import { coercePEMorDerToPrivateKey, convertPEMtoDER, exploreCertificate, keyOperationsFromPrivateKey, split_der } from 'node-opcua-crypto';
import type { HistoryReadValueIdOptions } from 'node-opcua-types';

import type { Instant } from '../../shared/model/common/types';
import type {
  NorthOPCUASettings,
  NorthOPCUASettingsSecurityMode,
  NorthOPCUASettingsSecurityPolicy
} from '../../shared/model/connector/north-settings.model';
import type {
  SouthOPCUAItemSettings,
  SouthOPCUASettings,
  SouthOPCUASettingsSecurityMode,
  SouthOPCUASettingsSecurityPolicy
} from '../../shared/model/connector/south-settings.model';
import type { SecurityWarning } from '../../shared/model/domain/engine.model';
import type { ServerIdentity, ServerIdentityTrustStatus, X509ServerIdentityDetails } from '../../shared/model/domain/server-identity.model';

import { type CertificateKeyPair, OPCUA_CERTIFICATE_KEY_TYPES } from '../model/certificate.model';
import type { ILogger } from '../model/logger.model';
import type CertificateService from './certificate.service';
import { encryptionService } from './encryption.service';
import type ServerIdentityVerifier from './server-identity-verifier';
import { explainExpiredCertificates } from './server-trust.utils';
import { checkServerNotRevoked, describeOutOfValidity, toX509ServerIdentity, validateChain } from './utils-server-identity';
import { setValidityError } from './utils-tls';

const NUM_VALUES_PER_NODE = 1000;
export const MAX_NUMBER_OF_NODE_TO_LOG = 10;

export const toOPCUASecurityMode = (securityMode: SouthOPCUASettingsSecurityMode | NorthOPCUASettingsSecurityMode): number => {
  switch (securityMode) {
    case 'none':
      return 1;
    case 'sign':
      return 2;
    case 'sign-and-encrypt':
      return 3;
  }
};

export const toOPCUASecurityPolicy = (
  securityPolicy: SouthOPCUASettingsSecurityPolicy | NorthOPCUASettingsSecurityPolicy | null | undefined
): string | undefined => {
  switch (securityPolicy) {
    case 'none':
      return 'none';
    case 'basic256':
      return 'Basic256';
    case 'basic128-rsa15':
      return 'Basic128Rsa15';
    case 'basic256-sha256':
      return 'Basic256Sha256';
    case 'aes128-sha256-rsa-oaep':
      return 'Aes128_Sha256_RsaOaep';
    case 'aes256-sha256-rsa-pss':
      return 'Aes256_Sha256_RsaPss';
    default:
      return undefined;
  }
};

/** The security policies the OPC Foundation deprecated: SHA-1, and RSA PKCS#1 v1.5 for Basic128Rsa15 */
const DEPRECATED_SECURITY_POLICIES: ReadonlyArray<string> = ['basic256', 'basic128-rsa15'];

/**
 * The security warnings of the settings of an OPC UA connector: the security mode None (no signature, no encryption, the
 * server not authenticated), or else a deprecated security policy, and no certificate selected for OIBus to present: the
 * one generated in memory instead changes at each start of OIBus, and the server, which trusts a client by its
 * certificate, refuses OIBus after each restart. The policy and the certificate are not used with the security mode None.
 * Whatever the security mode, the user authentication by certificate without a certificate selected: the connector cannot
 * connect (see `selectsNoOPCUAUserCertificate`).
 */
export const getOPCUASecurityWarnings = (
  settings: Pick<SouthOPCUASettings | NorthOPCUASettings, 'securityMode' | 'securityPolicy' | 'certificateId'> &
    Partial<Pick<SouthOPCUASettings | NorthOPCUASettings, 'authentication'>>
): Array<
  Extract<
    SecurityWarning,
    'opcua-security-none' | 'opcua-deprecated-policy' | 'opcua-certificate-missing' | 'opcua-user-certificate-missing'
  >
> => {
  const warnings: ReturnType<typeof getOPCUASecurityWarnings> = [];
  if (settings.securityMode === 'none') {
    warnings.push('opcua-security-none');
  } else {
    if (settings.securityPolicy && DEPRECATED_SECURITY_POLICIES.includes(settings.securityPolicy)) {
      warnings.push('opcua-deprecated-policy');
    }
    if (!settings.certificateId) {
      warnings.push('opcua-certificate-missing');
    }
  }
  if (selectsNoOPCUAUserCertificate(settings)) {
    warnings.push('opcua-user-certificate-missing');
  }
  return warnings;
};

/**
 * Whether the user authentication by certificate selects no certificate of the store (its configuration was imported
 * without private keys, for instance): the connector cannot connect until a user selects one (the
 * `opcua-user-certificate-missing` security warning)
 */
export const selectsNoOPCUAUserCertificate = (
  settings: Partial<Pick<SouthOPCUASettings | NorthOPCUASettings, 'authentication'>>
): boolean => settings.authentication?.type === 'cert' && !settings.authentication.certificateId;

/** Logs the security warnings of the settings of an OPC UA connector (see `getOPCUASecurityWarnings`), once connected */
export const logOPCUASecurityWarnings = (settings: SouthOPCUASettings | NorthOPCUASettings, logger: ILogger): void => {
  for (const warning of getOPCUASecurityWarnings(settings)) {
    switch (warning) {
      case 'opcua-security-none':
        logger.warn(
          'Connected with the security mode None: the messages are neither signed nor encrypted, and the server is not ' +
            'authenticated. Select the security mode "Sign and encrypt" if the server supports it'
        );
        break;
      case 'opcua-deprecated-policy':
        logger.warn(
          `Connected with the deprecated security policy "${toOPCUASecurityPolicy(settings.securityPolicy)}" (SHA-1): select ` +
            'Basic256Sha256, Aes128_Sha256_RsaOaep or Aes256_Sha256_RsaPss if the server supports it'
        );
        break;
      case 'opcua-certificate-missing':
        logger.warn(
          'Connected with a certificate generated at the start of OIBus, as the connector selects none: it changes at each ' +
            'restart, and the server refuses OIBus until it trusts the new one. Select a certificate of the certificate ' +
            'store in the Certificate setting, and have the server trust it'
        );
        break;
      case 'opcua-user-certificate-missing':
        // never connected: the connection fails first (see `createSessionConfigs`)
        break;
    }
  }
};

/** applicationUri of the certificate generated when the connector uses none (node-opcua's default one) */
const EPHEMERAL_APPLICATION_URI = `urn:${os.hostname()}:OIBus`;
let ephemeralProvider: Promise<InMemoryCertificateKeyPairProvider> | null = null;

/**
 * A certificate generated in memory once, for the connectors without certificate (security mode None, where the server
 * does not check it): node-opcua would otherwise create one in a PKI folder on disk.
 */
const getEphemeralProvider = (): Promise<InMemoryCertificateKeyPairProvider> => {
  ephemeralProvider ??= (async () => {
    const provider = new InMemoryCertificateKeyPairProvider();
    await provider.ensureCertificateExists({ applicationUri: EPHEMERAL_APPLICATION_URI, subject: '/CN=OIBus', dns: [os.hostname()] });
    return provider;
  })().catch((error: unknown) => {
    ephemeralProvider = null;
    throw error;
  });
  return ephemeralProvider;
};

/**
 * The certificate OIBus presents to the OPC UA server, given to node-opcua in memory: the private key of a certificate of
 * the store is never written to disk. With its applicationUri (the URN of its subjectAltName), which the client must
 * announce, or the server warns (W06) and may reject the session.
 */
export const getOPCUACertificate = async (
  keyPair: CertificateKeyPair | null
): Promise<{ provider: InMemoryCertificateKeyPairProvider; applicationUri: string | undefined }> => {
  if (!keyPair) {
    return { provider: await getEphemeralProvider(), applicationUri: EPHEMERAL_APPLICATION_URI };
  }
  const certificateDer = convertPEMtoDER(keyPair.certificate);
  const chain = keyPair.certificateChain ? split_der(convertPEMtoDER(keyPair.certificateChain)) : [];
  const privateKey = coercePEMorDerToPrivateKey(keyPair.privateKey);
  return {
    provider: new InMemoryCertificateKeyPairProvider([certificateDer, ...chain], privateKey),
    applicationUri: exploreCertificate(certificateDer).tbsCertificate.extensions?.subjectAltName?.uniformResourceIdentifier?.[0]
  };
};

/**
 * Runs `task` and rejects with `message` when it is not done after `timeoutMs`. Wired through a single promise settled by
 * either branch, instead of a `Promise.race`, so that neither branch is left pending once the other one settled (see
 * `getDAValues` of the OPC UA South connector). The task itself is not aborted: the caller has to clean up after a timeout.
 */
const withTimeout = <T>(task: () => Promise<T>, timeoutMs: number, message: string): Promise<T> =>
  new Promise<T>((resolve, reject) => {
    const timeoutId = setTimeout(() => reject(new Error(message)), timeoutMs);
    task().then(
      result => {
        clearTimeout(timeoutId);
        resolve(result);
      },
      (error: unknown) => {
        clearTimeout(timeoutId);
        reject(error);
      }
    );
  });

/**
 * The certificates the server presents, the certificate of the server first, then its chain: node-opcua gives the
 * certificate of the endpoint, which may be a DER chain.
 */
const toCertificateChain = (certificate: Certificate | Array<Certificate>): Array<Buffer> =>
  Array.isArray(certificate) ? certificate.flatMap(der => split_der(der)) : split_der(certificate);

/**
 * The trust store node-opcua checks the certificate of the server with (when securing the connection, so not with the
 * security mode None): it asks the connector whether it trusts the server (see `OPCUAServerTrust`), instead of looking in
 * trusted/, issuers/ and crl/ folders on disk. node-opcua checks it when it fetches the endpoint, before opening the secure
 * channel, so before sending any credential. The trust is the connector's own, so a certificate is never trusted or
 * rejected through the store itself.
 *
 * node-opcua also checks the certificate of OIBus itself with this store, when it connects (a sanity check, expecting it to
 * be untrusted): it is not the certificate of the server, so it is never compared with the identity trusted for the server
 * (it would be refused, and presented to the user as the identity of the server to trust).
 */
export class ServerIdentityCertificateStore implements ICertificateStore {
  referenceCounter = 0;

  private readonly isServerTrusted: (chain: Array<Buffer>) => boolean;
  private readonly ownCertificate: Certificate | null;

  /**
   * @param isServerTrusted whether the server presenting this chain (its certificate first) is trusted
   * @param ownCertificate the certificate OIBus presents to the server, which this store does not check
   */
  constructor(isServerTrusted: (chain: Array<Buffer>) => boolean, ownCertificate: Certificate | null = null) {
    this.isServerTrusted = isServerTrusted;
    this.ownCertificate = ownCertificate;
  }

  async initialize(): Promise<void> {
    // Nothing to load: the trust is the connector's own
  }

  async dispose(): Promise<void> {
    // Nothing to release
  }

  checkCertificate(certificate: Certificate | Array<Certificate>): Promise<StatusCode> {
    const chain = toCertificateChain(certificate);
    if (this.ownCertificate && chain[0]?.equals(this.ownCertificate)) {
      // As node-opcua expects for the certificate of the application itself: it is not in its own trust list
      return Promise.resolve(StatusCodes.BadCertificateUntrusted);
    }
    return Promise.resolve(chain.length > 0 && this.isServerTrusted(chain) ? StatusCodes.Good : StatusCodes.BadCertificateUntrusted);
  }

  async verifyCertificate(certificate: Certificate | Array<Certificate>): Promise<string> {
    return (await this.checkCertificate(certificate)).name;
  }

  async getTrustStatus(certificate: Certificate): Promise<StatusCode> {
    return await this.checkCertificate(certificate);
  }

  async trustCertificate(): Promise<void> {
    // Trusted by a user through the certificate store of OIBus, never by node-opcua
  }

  async rejectCertificate(): Promise<void> {
    // Refused by the connector itself
  }

  async addIssuer(): Promise<void> {
    // The authorities trusted are the ones of the certificate store of OIBus
  }

  async addRevocationList(): Promise<void> {
    // The certificates revoked are the ones of the certificate store of OIBus
  }
}

/**
 * The validation of the certificate of the server of an OPC UA connector (with a security mode other than None), against
 * the certificate of the store its settings select (`trustedCertificateId`): the certificate of the server trusted as is,
 * or a certification authority which issued it (see `validateChain`). No revocation list (CRL) is needed: the certificates
 * revoked in the store are refused, whatever the certificate trusted. A server refused is kept as pending (see
 * `ServerIdentityVerifier`), until a user trusts it.
 */
export class OPCUAServerTrust {
  private lastProbe: { identity: ServerIdentity; chain: Array<Buffer> } | null = null;

  private readonly getSettings: () => SouthOPCUASettings | NorthOPCUASettings;
  private readonly getFormIdentity: () => ServerIdentity | null;
  private readonly certificateService: CertificateService;
  private readonly verifier: ServerIdentityVerifier;

  constructor(
    getSettings: () => SouthOPCUASettings | NorthOPCUASettings,
    getFormIdentity: () => ServerIdentity | null,
    certificateService: CertificateService,
    verifier: ServerIdentityVerifier
  ) {
    this.getSettings = getSettings;
    this.getFormIdentity = getFormIdentity;
    this.certificateService = certificateService;
    this.verifier = verifier;
  }

  /**
   * The certificate trusted (PEM): the one trusted in the form of the connector (not saved yet), or the certificate of the
   * store the settings select, `null` when none is. Fails when the certificate selected was revoked.
   */
  private trustedCertificate(): string | null {
    // the certificate of the server is not checked with the security mode None
    if (this.getSettings().securityMode === 'none') {
      return null;
    }
    const formIdentity = this.getFormIdentity();
    const formCertificate = formIdentity?.type === 'x509' ? (formIdentity.details as X509ServerIdentityDetails).certificate : undefined;
    if (formCertificate) {
      return formCertificate;
    }
    const { trustedCertificateId } = this.getSettings();
    return trustedCertificateId ? this.certificateService.getTrustedCertificate(trustedCertificateId).certificate : null;
  }

  /**
   * The identity the server presents on the endpoint of the settings (see `retrieveOPCUAServerCertificates`), without opening a
   * session: `null` with the security mode None. Fails when the server presents a certificate revoked in the store.
   */
  async retrieveServerIdentity(): Promise<ServerIdentity | null> {
    const chain = await retrieveOPCUAServerCertificates(this.getSettings());
    if (!chain) {
      this.lastProbe = null;
      return null;
    }
    const revoked = checkServerNotRevoked(toFingerprints(chain), this.certificateService.getRevocationList());
    if (revoked) {
      this.lastProbe = null;
      throw revoked;
    }
    const identity = toX509ServerIdentity(chain[0]);
    this.lastProbe = { identity, chain };
    return identity;
  }

  /** Whether the identity the server presented at the last `retrieveServerIdentity` validates against the certificate trusted */
  status(presented: ServerIdentity): ServerIdentityTrustStatus {
    if (this.lastProbe?.identity.fingerprint !== presented.fingerprint) {
      return 'unknown';
    }
    const trustedCertificate = this.trustedCertificate();
    if (!trustedCertificate) {
      return 'unknown';
    }
    const { trusted, outOfValidity } = validateChain(this.lastProbe.chain, trustedCertificate);
    if (!trusted && outOfValidity) {
      setValidityError(presented, outOfValidity);
    }
    return trusted ? 'trusted' : 'changed';
  }

  /**
   * The check of the certificate of the server for a connection (see `ServerIdentityCertificateStore`), against the
   * certificate trusted now: a certificate selected but revoked fails the connection, before the server is reached.
   * An expired certificate trusted as is is accepted, with a warning: many OPC UA servers keep the self-signed certificate
   * they generated, and the user trusted this very one.
   */
  connectionCheck(): (chain: Array<Buffer>) => boolean {
    const trustedCertificate = this.trustedCertificate();
    // a certificate trusted as is is the identity trusted, an authority is not the certificate of the server
    const trustedIdentity =
      trustedCertificate && !new crypto.X509Certificate(trustedCertificate).ca
        ? toX509ServerIdentity(new crypto.X509Certificate(trustedCertificate).raw)
        : null;
    // node-opcua may check the certificate of the server several times for a connection
    let warned = false;
    return chain => {
      const revoked = checkServerNotRevoked(toFingerprints(chain), this.certificateService.getRevocationList());
      if (revoked) {
        this.verifier.refuseRevoked(revoked);
        return false;
      }
      const validation = trustedCertificate ? validateChain(chain, trustedCertificate) : null;
      if (validation?.trusted) {
        const warning =
          validation.outOfValidity && !warned
            ? `${describeOutOfValidity(validation.outOfValidity)}. OIBus still accepts it, as this very certificate is trusted`
            : null;
        warned ||= warning !== null;
        this.verifier.accept(warning);
        return true;
      }
      if (validation?.outOfValidity) {
        this.verifier.refuseOutOfValidity(describeOutOfValidity(validation.outOfValidity));
        return false;
      }
      this.verifier.refuse(toX509ServerIdentity(chain[0]), trustedCertificate ? 'changed' : 'unknown', trustedIdentity);
      return false;
    };
  }
}

/** The SHA-256 fingerprints of certificates (DER) */
const toFingerprints = (chain: Array<Buffer>): Array<string> => chain.map(der => new crypto.X509Certificate(der).fingerprint256);

/** Whether two OPC UA URLs designate the same host and port, whatever their path and the case of the host */
const sameEndpointAddress = (endpointUrl: string | null | undefined, url: string): boolean => {
  const toAddress = (value: string) => {
    const match = /^opc\.tcp:\/\/([^/:]+|\[[^\]]+\])(?::(\d+))?/i.exec(value.trim());
    return match ? `${match[1].toLowerCase()}:${match[2] ?? '4840'}` : null;
  };
  const address = endpointUrl ? toAddress(endpointUrl) : null;
  return address !== null && address === toAddress(url);
};

/** The short name of an OPC UA security policy URI (`http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256`). */
const toSecurityPolicyName = (securityPolicyUri: string | null | undefined): string => {
  const uri = securityPolicyUri ?? '';
  return uri.substring(uri.lastIndexOf('#') + 1);
};

/**
 * The application certificate the OPC UA server presents on the endpoint of the security mode and policy of the settings,
 * with its chain (DER, the certificate of the server first), read from the endpoints the server advertises: no session is
 * opened, so no credential is sent. `null` with the security mode None, where the certificate of the server is not checked
 * (nothing authenticates the server).
 */
export const retrieveOPCUAServerCertificates = async (settings: SouthOPCUASettings | NorthOPCUASettings): Promise<Array<Buffer> | null> => {
  if (settings.securityMode === 'none') {
    return null;
  }
  const { provider, applicationUri } = await getOPCUACertificate(null);
  const client = OPCUAClient.create({
    applicationName: 'OIBus',
    applicationUri,
    connectionStrategy: { initialDelay: 1000, maxRetry: 1 },
    transportTimeout: settings.connectionTimeout,
    endpointMustExist: false,
    certificateKeyPairProvider: provider,
    clientCertificateManager: new InMemoryCertificateStore()
  });
  try {
    const getEndpoints = async () => {
      await client.connect(settings.url);
      return await client.getEndpoints();
    };
    const endpoints = await withTimeout(
      getEndpoints,
      settings.connectionTimeout,
      `Connection timeout: no endpoint received after ${settings.connectionTimeout} ms`
    );
    const securityMode = toOPCUASecurityMode(settings.securityMode) as MessageSecurityMode;
    const securityPolicy = toOPCUASecurityPolicy(settings.securityPolicy)?.toLowerCase();
    const candidates = endpoints.filter(
      e =>
        e.securityMode === securityMode &&
        (!securityPolicy || toSecurityPolicyName(e.securityPolicyUri).toLowerCase() === securityPolicy) &&
        e.serverCertificate?.length
    );
    // The endpoint of the URL connected to, as node-opcua checks the certificate of: a server may advertise several URLs
    // (one per host name or network interface), each with its own certificate
    const endpoint = candidates.find(e => sameEndpointAddress(e.endpointUrl, settings.url)) ?? candidates[0];
    if (!endpoint) {
      throw new Error(
        `The server has no endpoint with the security mode "${settings.securityMode}" and the security policy "${settings.securityPolicy}"`
      );
    }
    return toCertificateChain(endpoint.serverCertificate);
  } finally {
    await client.disconnect().catch(() => {
      /* the identity, or the error, is the result worth reporting */
    });
  }
};

/**
 * The options and user identity to open a session with. `isServerTrusted` decides whether the connection goes on with
 * the server presenting a certificate chain (see `ServerIdentityCertificateStore` and `OPCUAServerTrust.connectionCheck`).
 */
export const createSessionConfigs = async (
  connectorId: string,
  connectorName: string,
  settings: SouthOPCUASettings | NorthOPCUASettings,
  requestTimeout: number,
  certificateService: CertificateService,
  isServerTrusted: (chain: Array<Buffer>) => boolean
) => {
  const { provider, applicationUri } = await getOPCUACertificate(
    settings.certificateId
      ? certificateService.getKeyPair(settings.certificateId, 'client-authentication', OPCUA_CERTIFICATE_KEY_TYPES)
      : null
  );
  const options: OPCUAClientOptions = {
    applicationName: 'OIBus',
    applicationUri,
    connectionStrategy: {
      initialDelay: 1000,
      maxRetry: 1
    },
    securityMode: toOPCUASecurityMode(settings.securityMode),
    securityPolicy: toOPCUASecurityPolicy(settings.securityPolicy),
    endpointMustExist: false,
    keepSessionAlive: settings.keepSessionAlive,
    // Bounds the TCP connection and the OPC-UA handshake (HEL/ACK) of each connection attempt, see createOPCUASession for the whole connection
    transportTimeout: settings.connectionTimeout,
    // How long a request (read, history read, browse, write...) waits for its response. The session timeout is left to the node-opcua
    // default: it is how long the server keeps an idle session, which has nothing to do with the duration of one request
    defaultTransactionTimeout: requestTimeout,
    keepPendingSessionsOnDisconnect: false,
    clientName: `${connectorName}-${connectorId}`,
    // The certificate and its key in memory: node-opcua also gives this provider to the client it uses to find the
    // endpoint of the server
    certificateKeyPairProvider: provider,
    clientCertificateManager: new ServerIdentityCertificateStore(isServerTrusted, provider.getCertificate())
  };

  let userIdentity: UserIdentityInfo;
  switch (settings.authentication.type) {
    case 'basic':
      userIdentity = {
        type: UserTokenType.UserName,
        userName: settings.authentication.username!,
        password: encryptionService.decryptText(settings.authentication.password!)
      };
      break;
    case 'cert': {
      // The certificate identifying the user, from the store: it is not the one securing the connection
      if (!settings.authentication.certificateId) {
        throw new Error(
          'The user authentication by certificate selects no certificate: select the certificate identifying the user, from ' +
            'the certificate store, in the authentication settings'
        );
      }
      const { certificate, privateKey } = certificateService.getKeyPair(
        settings.authentication.certificateId,
        'client-authentication',
        OPCUA_CERTIFICATE_KEY_TYPES
      );
      userIdentity = {
        type: UserTokenType.Certificate,
        certificateData: convertPEMtoDER(certificate),
        // The key signs the user token without being handed to node-opcua as a raw PEM
        keyOperations: keyOperationsFromPrivateKey({ hidden: privateKey })
      };
      break;
    }
    default:
      userIdentity = { type: UserTokenType.Anonymous };
  }

  return { options, userIdentity };
};

/**
 * Same as node-opcua's `OPCUAClient.createSession(endpointUrl, userIdentity, options)` - connect a client,
 * open a session on it, and disconnect that client when the session is closed - except that the client
 * is also disconnected when connecting or creating the session fails. node-opcua's static helper leaves
 * the client connected in that case (e.g. a rejected user or certificate): nothing references it anymore,
 * so it can never be closed and keeps reconnecting to the server in the background for the lifetime of
 * the process, silently - while every later attempt opens yet another one.
 *
 * The whole connection (client connection with its retries, secure channel, session creation and activation) is bounded by
 * `connectionTimeout`: node-opcua only bounds each step, so an unreachable or slow server could otherwise keep the
 * connector connecting for much longer.
 */
export const createOPCUASession = async (
  endpointUrl: string,
  userIdentity: UserIdentityInfo,
  options: OPCUAClientOptions,
  connectionTimeout: number
): Promise<ClientSession> => {
  const client = OPCUAClient.create(options);
  let session: ClientSession;
  try {
    const connect = async () => {
      await client.connect(endpointUrl);
      return await client.createSession2(userIdentity);
    };
    session = await withTimeout(connect, connectionTimeout, `Connection timeout: not connected after ${connectionTimeout} ms`);
  } catch (error: unknown) {
    await client.disconnect().catch(() => {
      /* already broken - the original error is the one worth reporting */
    });
    throw error;
  }
  const closeSession = session.close.bind(session) as (deleteSubscriptions?: boolean) => Promise<void>;
  // Only the promise form of close() is used in OIBus - no callback overload to forward.
  session.close = (async (deleteSubscriptions?: boolean) => {
    try {
      await closeSession(deleteSubscriptions ?? true);
    } finally {
      await client.disconnect();
    }
  }) as ClientSession['close'];
  return session;
};

/**
 * The error of a session which could not be opened, telling when a certificate OIBus presents (the one securing the
 * connection, or the one identifying the user) has expired: the servers answer with various codes
 */
export const toOPCUASessionError = (
  error: unknown,
  { certificateId, authentication }: SouthOPCUASettings | NorthOPCUASettings,
  certificateService: CertificateService
): unknown =>
  explainExpiredCertificates(
    error,
    [certificateId, authentication.type === 'cert' ? authentication.certificateId : null],
    certificateService
  );

export const getHistoryReadRequest = (
  startTime: Instant,
  endTime: Instant,
  aggregate: string,
  resampling: string | undefined,
  nodesToRead: Array<HistoryReadValueIdOptions>
): HistoryReadRequest => {
  let historyReadDetails: ReadRawModifiedDetails | ReadProcessedDetails;
  switch (aggregate) {
    case 'average':
      historyReadDetails = new ReadProcessedDetails({
        startTime: new Date(startTime),
        endTime: new Date(endTime),
        aggregateType: Array(nodesToRead.length).fill(AggregateFunction.Average),
        processingInterval: getResamplingValue(resampling)
      });
      break;
    case 'minimum':
      historyReadDetails = new ReadProcessedDetails({
        startTime: new Date(startTime),
        endTime: new Date(endTime),
        aggregateType: Array(nodesToRead.length).fill(AggregateFunction.Minimum),
        processingInterval: getResamplingValue(resampling)
      });
      break;
    case 'maximum':
      historyReadDetails = new ReadProcessedDetails({
        startTime: new Date(startTime),
        endTime: new Date(endTime),
        aggregateType: Array(nodesToRead.length).fill(AggregateFunction.Maximum),
        processingInterval: getResamplingValue(resampling)
      });
      break;
    case 'count':
      historyReadDetails = new ReadProcessedDetails({
        startTime: new Date(startTime),
        endTime: new Date(endTime),
        aggregateType: Array(nodesToRead.length).fill(AggregateFunction.Count),
        processingInterval: getResamplingValue(resampling)
      });
      break;
    case 'raw':
    default:
      historyReadDetails = new ReadRawModifiedDetails({
        startTime: new Date(startTime),
        endTime: new Date(endTime),
        isReadModified: false,
        returnBounds: false,
        numValuesPerNode: NUM_VALUES_PER_NODE
      });
      break;
  }
  return new HistoryReadRequest({
    historyReadDetails,
    nodesToRead,
    releaseContinuationPoints: false,
    timestampsToReturn: TimestampsToReturn.Both
  });
};

export const getResamplingValue = (resampling: string | undefined): number | undefined => {
  switch (resampling) {
    case '1s':
      return 1000;
    case '10s':
      return 1000 * 10;
    case '30s':
      return 1000 * 30;
    case '1min':
      return 1000 * 60;
    case '1h':
      return 1000 * 3600;
    case '1d':
      return 1000 * 3600 * 24;
    case 'none':
    default:
      return undefined;
  }
};

export const getTimestamp = (dataValue: DataValue, settings: SouthOPCUAItemSettings, oibusTimestamp: Instant): Instant => {
  switch (settings.timestampOrigin) {
    case 'point':
      return dataValue.sourceTimestamp ? dataValue.sourceTimestamp.toISOString() : oibusTimestamp;
    case 'server':
      return dataValue.serverTimestamp ? dataValue.serverTimestamp.toISOString() : oibusTimestamp;
    default:
      return oibusTimestamp;
  }
};

export const parseOPCUAValue = (itemName: string, opcuaVariant: Variant, logger: ILogger): string => {
  switch (opcuaVariant.dataType) {
    case DataType.String:
      return opcuaVariant.value ? opcuaVariant.value.split('\0')[0] : '';
    case DataType.Float:
    case DataType.Double:
    case DataType.SByte:
    case DataType.Int16:
    case DataType.Int32:
    case DataType.Byte:
    case DataType.UInt16:
    case DataType.UInt32:
      return opcuaVariant.value.toString();

    case DataType.UInt64:
      return Buffer.concat([
        new Uint8Array(Uint32Array.of(opcuaVariant.value[0]).buffer).reverse(),
        new Uint8Array(Uint32Array.of(opcuaVariant.value[1]).buffer).reverse()
      ])
        .readBigUInt64BE()
        .toString();
    case DataType.Int64:
      return Buffer.concat([
        new Uint8Array(Uint32Array.of(opcuaVariant.value[0]).buffer).reverse(),
        new Uint8Array(Uint32Array.of(opcuaVariant.value[1]).buffer).reverse()
      ])
        .readBigInt64BE()
        .toString();

    case DataType.ByteString:
      return opcuaVariant.value.toString('hex');

    case DataType.Boolean:
      return opcuaVariant.value ? '1' : '0';

    case DataType.DateTime:
      return DateTime.fromJSDate(opcuaVariant.value).toUTC().toISO()!;

    case DataType.Null:
      return '';

    case DataType.Variant:
    case DataType.DataValue:
    case DataType.DiagnosticInfo:
    case DataType.ExpandedNodeId:
    case DataType.ExtensionObject:
    case DataType.XmlElement:
    case DataType.NodeId:
    case DataType.LocalizedText:
    case DataType.QualifiedName:
    case DataType.Guid:
    case DataType.StatusCode:
      logger.debug(`Item ${itemName} with value ${opcuaVariant.value} of type ${opcuaVariant.dataType} could not be parsed`);
      return '';
  }
};

export const logMessages = (
  logs: Map<string, { description: string; affectedNodes: Array<string> }>,
  logger: ILogger,
  logCtx: Record<string, string> = {}
) => {
  for (const [statusCode, log] of logs.entries()) {
    if (log.affectedNodes.length > MAX_NUMBER_OF_NODE_TO_LOG) {
      logger.debug(
        logCtx,
        `${statusCode} status code (${log.description}): [${log.affectedNodes[0]}..${log.affectedNodes[log.affectedNodes.length - 1]}]`
      );
    } else {
      logger.debug(logCtx, `${log.description} with status code ${statusCode}: [${log.affectedNodes.toString()}]`);
    }
  }
};

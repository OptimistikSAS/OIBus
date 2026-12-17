import crypto from 'node:crypto';
import tls from 'node:tls';

import type { StandardCertificateAuthorities, SystemCertificateStore } from '../../shared/model/domain/engine.model';
import type { CertificateAuthoritiesDTO } from '../../shared/model/internal/engine.model';

import type { ILogger } from '../model/logger.model';

/** Where Node.js reads the certification authorities of the operating system, on this platform */
export const getSystemCertificateStore = (platform: NodeJS.Platform = process.platform): SystemCertificateStore => {
  if (platform === 'win32') {
    return 'windows';
  }
  return platform === 'darwin' ? 'macos' : 'openssl';
};

/**
 * The certificate file and directory Node.js reads the certification authorities of the operating system from, with the
 * `openssl` store: the ones of the `SSL_CERT_FILE` and `SSL_CERT_DIR` environment variables, else the defaults of the
 * OpenSSL built into Node.js (`/etc/ssl`, where the distributions keep the certification authorities they trust)
 */
export const getSystemCertificateLocations = (store: SystemCertificateStore, env: NodeJS.ProcessEnv = process.env): Array<string> =>
  store === 'openssl' ? [env.SSL_CERT_FILE || '/etc/ssl/cert.pem', env.SSL_CERT_DIR || '/etc/ssl/certs'] : [];

/** The fingerprints of PEM certificates, the ones which cannot be parsed left out */
const toFingerprints = (certificates: Array<string>): Set<string> => {
  const fingerprints = new Set<string>();
  for (const certificate of certificates) {
    try {
      fingerprints.add(new crypto.X509Certificate(certificate).fingerprint256);
    } catch {
      // not counted: Node.js does not trust it either
    }
  }
  return fingerprints;
};

let applied: CertificateAuthoritiesDTO | null = null;

/**
 * Sets the certification authorities the standard validation trusts in this thread: the ones bundled with Node.js and the
 * ones of `NODE_EXTRA_CA_CERTS`, with the ones of the operating system or not. Every TLS client of this thread which does
 * not give its own certification authorities (`ca`) uses them for the connections it opens from now on: the connectors with
 * the standard validation, the registration with OIAnalytics, the log exports... A connector trusting a certificate of the
 * store gives it as its only certification authority, so none of these. Each worker thread has its own list: the log
 * transports set it too.
 *
 * Node.js reads the store of the operating system once per process (later changes of the store need a restart). When the
 * store cannot be read or its certificates cannot be used, the standard validation trusts the certification authorities of
 * Node.js only, and the error tells why.
 */
export const applyStandardCertificateAuthorities = (authorities: StandardCertificateAuthorities): CertificateAuthoritiesDTO => {
  const bundled = tls.getCACertificates('bundled');
  const extra = tls.getCACertificates('extra');
  const systemStore = getSystemCertificateStore();
  const status: CertificateAuthoritiesDTO = {
    standardCertificateAuthorities: authorities,
    bundled: bundled.length,
    extra: extra.length,
    system: 0,
    systemNotBundled: 0,
    systemStore,
    systemLocations: getSystemCertificateLocations(systemStore),
    error: null
  };
  if (authorities === 'bundled-and-system') {
    try {
      const system = tls.getCACertificates('system');
      tls.setDefaultCACertificates([...bundled, ...extra, ...system]);
      const systemFingerprints = toFingerprints(system);
      const bundledFingerprints = toFingerprints(bundled);
      applied = {
        ...status,
        system: systemFingerprints.size,
        systemNotBundled: [...systemFingerprints].filter(fingerprint => !bundledFingerprints.has(fingerprint)).length
      };
      return applied;
    } catch (error: unknown) {
      status.error = (error as Error).message;
    }
  }
  // the certification authorities of the operating system are left out, even when NODE_USE_SYSTEM_CA or --use-system-ca
  // added them: the setting decides
  tls.setDefaultCACertificates([...bundled, ...extra]);
  applied = status;
  return applied;
};

/** The certification authorities applied last in this thread (see `applyStandardCertificateAuthorities`), null before */
export const getAppliedCertificateAuthorities = (): CertificateAuthoritiesDTO | null => applied;

const SYSTEM_STORE_NAMES: Record<SystemCertificateStore, string> = {
  windows: 'the Windows certificate store',
  macos: 'the macOS keychains',
  openssl: 'the OpenSSL certificate file and directory'
};

/** What the standard validation trusts, for the logs: the level of the log, and its message */
export const describeCertificateAuthorities = (
  status: CertificateAuthoritiesDTO
): { level: 'info' | 'warn' | 'error'; message: string } => {
  const extra = status.extra ? ` and ${status.extra} of NODE_EXTRA_CA_CERTS` : '';
  const bundled = `the ${status.bundled} certification authorities bundled with Node.js${extra}`;
  if (status.error) {
    return {
      level: 'error',
      message: `The certification authorities of the operating system could not be read (${status.error}): the standard certificate validation trusts ${bundled} only`
    };
  }
  if (status.standardCertificateAuthorities === 'bundled') {
    return { level: 'info', message: `The standard certificate validation trusts ${bundled}` };
  }
  const locations = status.systemLocations.length ? ` (${status.systemLocations.join(', ')})` : '';
  const store = `${SYSTEM_STORE_NAMES[status.systemStore]}${locations}`;
  if (!status.system) {
    return {
      level: 'warn',
      message: `No certification authority was found in ${store}: the standard certificate validation trusts ${bundled} only`
    };
  }
  return {
    level: 'info',
    message:
      `The standard certificate validation trusts ${bundled}, and the ${status.system} of ${store}, ` +
      `${status.systemNotBundled} of them not bundled with Node.js`
  };
};

/** Logs what the standard validation trusts (see `describeCertificateAuthorities`) */
export const logCertificateAuthorities = (status: CertificateAuthoritiesDTO, logger: ILogger): void => {
  const { level, message } = describeCertificateAuthorities(status);
  logger[level](message);
};

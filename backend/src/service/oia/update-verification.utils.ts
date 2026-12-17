import { isClearTextUrl, usesTls } from '../../../shared/model/domain/engine.model';
import { SERVER_CERTIFICATE_VALIDATIONS } from '../../../shared/model/domain/server-identity.model';

import type { OIAnalyticsRegistration } from '../../model/oianalytics-registration.model';

/** A SHA-256 digest in hexadecimal, as OIAnalytics sends the one of a release archive */
const SHA256_PATTERN = /^[0-9a-f]{64}$/i;

/**
 * Why OIBus refuses an update from OIAnalytics over this registration, `null` when it accepts it. OIBus installs the archive
 * OIAnalytics sends when its digest is the one OIAnalytics checked: the archive and its digest must come over an
 * authenticated channel, an `https://` host whose certificate is validated, with the standard validation or against a
 * trusted certificate of the store. A proxy does not weaken it: the TLS connection to an `https://` host is tunnelled through
 * it, from OIBus to OIAnalytics.
 */
export const getUpdateChannelRefusal = (
  registration: Pick<OIAnalyticsRegistration, 'host' | 'certificateValidation' | 'trustedCertificateId'>
): string | null => {
  if (isClearTextUrl(registration.host)) {
    return (
      `OIBus talks to OIAnalytics on an http:// host (${registration.host}): the update and its digest could be altered on the ` +
      'network. Register on an https:// host to receive updates'
    );
  }
  if (!usesTls(registration.host)) {
    return `The host of OIAnalytics (${registration.host}) is not an https:// URL: updates are only received over https://`;
  }
  if (!(SERVER_CERTIFICATE_VALIDATIONS as ReadonlyArray<string>).includes(registration.certificateValidation)) {
    return (
      `The registration does not validate the certificate of OIAnalytics (validation ${registration.certificateValidation}): ` +
      'updates are only received from an OIAnalytics whose certificate is validated'
    );
  }
  if (registration.certificateValidation === 'trusted' && !registration.trustedCertificateId) {
    return (
      'The registration validates the certificate of OIAnalytics against a trusted certificate, but none is selected: review ' +
      'the identity of OIAnalytics from the registration to receive updates'
    );
  }
  return null;
};

/**
 * Why OIBus refuses the digest OIAnalytics sent for a release archive, `null` when it is a SHA-256 digest. Without one, OIBus
 * could not tell the archive it downloads is the one OIAnalytics checked.
 */
export const getUpdateDigestRefusal = (assetSha256: string | null | undefined): string | null => {
  if (!assetSha256) {
    return (
      'OIAnalytics sent no SHA-256 digest of the release archive: OIBus installs only an archive whose digest OIAnalytics ' +
      'checked. Update OIAnalytics to a version that checks the build provenance of the OIBus releases'
    );
  }
  if (!SHA256_PATTERN.test(assetSha256)) {
    return `The SHA-256 digest OIAnalytics sent for the release archive (${assetSha256}) is not a SHA-256 digest`;
  }
  return null;
};

/** Whether the digest of the downloaded archive is the one OIAnalytics sent, whatever the case of their hexadecimal digits */
export const isExpectedDigest = (actual: string, expected: string): boolean => actual.toLowerCase() === expected.toLowerCase();

import { PresentedServerIdentity } from '@oibus/shared/domain/server-identity.model';
import { ServerTrustStateDTO } from '@oibus/shared/internal/server-identity.model';

/**
 * The settings telling which server a connector connects to, and how it validates its certificate: an identity is trusted
 * for this server only
 */
const ENDPOINT_SETTINGS = [
  'url',
  'host',
  'port',
  'securityMode',
  'securityPolicy',
  'sslMode',
  'encryption',
  'useOiaModule',
  'certificateValidation',
  'trustedCertificateId',
  'trustedHostKeyId'
];

/** The objects of the settings holding them, besides the settings themselves (OIAnalytics and database connectors) */
const NESTED_ENDPOINT_SETTINGS = ['specificSettings', 'connectionSettings'];

/** The server the settings connect to, to drop an identity trusted in a form when it changes */
export function serverEndpointOf(settings: object | null | undefined): string {
  const values = (settings ?? {}) as Record<string, unknown>;
  const endpointOf = (object: unknown) => ENDPOINT_SETTINGS.map(key => ((object ?? {}) as Record<string, unknown>)[key] ?? null);
  return JSON.stringify([endpointOf(values), ...NESTED_ENDPOINT_SETTINGS.map(key => endpointOf(values[key]))]);
}

/** Whether the identity a server presents must be reviewed before the connector connects to it: it is not trusted */
export function mustReviewServerIdentity(presented: PresentedServerIdentity | null): boolean {
  return !!presented && presented.status !== 'trusted';
}

/**
 * The trust shown on the page of a connector: the identity it refused only while it runs (a stopped connector refuses
 * nothing), and nothing at all when there is nothing to show - no identity trusted nor refused, as for a connector which
 * does not check the identity of its server with its settings (OPC UA with the security mode None), or which did not
 * connect yet.
 */
export function toDisplayedServerTrust(state: ServerTrustStateDTO | null, running: boolean): ServerTrustStateDTO | null {
  if (!state) {
    return null;
  }
  const displayed = running ? state : { ...state, pending: null };
  return displayed.identity || displayed.pending ? displayed : null;
}

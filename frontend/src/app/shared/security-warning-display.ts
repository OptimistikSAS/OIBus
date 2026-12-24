import { SecurityWarning } from '@oibus/shared/domain/engine.model';

/**
 * How the web UI shows a security warning: what it is about (a server, the registration, the log export) and the page
 * where it is set, what is wrong and where the doc explains it. A warning about a connector is labelled with the connector
 * and links to its page instead (`serverKey` and `link` null).
 */
export interface SecurityWarningDisplay {
  serverKey: string | null;
  /** The page of the web UI where what the warning is about is set */
  link: Array<string> | null;
  messageKey: string;
  helpKey: string;
  /** The page of the doc (and its section) explaining how to fix it */
  helpPath: string;
}

export const SECURITY_WARNING_DISPLAY: Record<SecurityWarning, SecurityWarningDisplay> = {
  'web-server-http': {
    serverKey: 'security-warnings.web-server',
    link: ['/engine'],
    messageKey: 'security-warnings.web-server-http',
    helpKey: 'security-warnings.help-http',
    helpPath: 'guide/administration/engine-settings#https'
  },
  'web-server-self-signed': {
    serverKey: 'security-warnings.web-server',
    link: ['/engine'],
    messageKey: 'security-warnings.web-server-self-signed',
    helpKey: 'security-warnings.help-self-signed',
    helpPath: 'guide/administration/engine-settings#replacing-the-self-signed-certificate'
  },
  'proxy-server-http': {
    serverKey: 'security-warnings.proxy-server',
    link: ['/engine'],
    messageKey: 'security-warnings.proxy-server-http',
    helpKey: 'security-warnings.help-http',
    helpPath: 'guide/administration/engine-settings#proxy-server-https'
  },
  'proxy-server-self-signed': {
    serverKey: 'security-warnings.proxy-server',
    link: ['/engine'],
    messageKey: 'security-warnings.proxy-server-self-signed',
    helpKey: 'security-warnings.help-self-signed',
    // the clients of the proxy server trust a certificate otherwise than browsers
    helpPath: 'guide/administration/engine-settings#proxy-server-https'
  },
  'oianalytics-http': {
    serverKey: 'security-warnings.oianalytics',
    link: ['/engine', 'oianalytics'],
    messageKey: 'security-warnings.oianalytics-http',
    helpKey: 'security-warnings.help-clear-text',
    helpPath: 'guide/administration/oianalytics-registration#network-configuration'
  },
  'loki-http': {
    serverKey: 'security-warnings.loki',
    link: ['/engine'],
    messageKey: 'security-warnings.loki-http',
    helpKey: 'security-warnings.help-clear-text',
    helpPath: 'guide/administration/engine-settings#loki'
  },
  // the security settings of the North OPC UA connector are those of the South one, which the doc details
  'opcua-security-none': {
    serverKey: null,
    link: null,
    messageKey: 'security-warnings.opcua-security-none',
    helpKey: 'security-warnings.help-opcua',
    helpPath: 'guide/south-connectors/opcua#security-settings'
  },
  'opcua-deprecated-policy': {
    serverKey: null,
    link: null,
    messageKey: 'security-warnings.opcua-deprecated-policy',
    helpKey: 'security-warnings.help-opcua',
    helpPath: 'guide/south-connectors/opcua#security-settings'
  },
  'opcua-certificate-missing': {
    serverKey: null,
    link: null,
    messageKey: 'security-warnings.opcua-certificate-missing',
    helpKey: 'security-warnings.help-client-certificate',
    helpPath: 'guide/south-connectors/opcua#communication-certificate'
  },
  'opcua-user-certificate-missing': {
    serverKey: null,
    link: null,
    messageKey: 'security-warnings.opcua-user-certificate-missing',
    helpKey: 'security-warnings.help-client-certificate',
    helpPath: 'guide/south-connectors/opcua#authentication-certificate'
  },
  'clear-text-credentials': {
    serverKey: null,
    link: null,
    messageKey: 'security-warnings.clear-text-credentials',
    helpKey: 'security-warnings.help-clear-text',
    helpPath: 'guide/security/overview#credentials-sent-in-clear'
  },
  // the authentication settings of the North MQTT connector are those of the South one, which the doc details
  'client-certificate-missing': {
    serverKey: null,
    link: null,
    messageKey: 'security-warnings.client-certificate-missing',
    helpKey: 'security-warnings.help-client-certificate',
    helpPath: 'guide/south-connectors/mqtt#certificate-authentication'
  },
  'connection-string-weakens-tls': {
    serverKey: null,
    link: null,
    messageKey: 'security-warnings.connection-string-weakens-tls',
    helpKey: 'security-warnings.help-clear-text',
    helpPath: 'guide/security/overview#connection-strings-weakening-tls'
  }
};

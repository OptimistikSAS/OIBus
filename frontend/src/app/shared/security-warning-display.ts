import { SecurityWarning } from '@oibus/shared/domain/engine.model';

/** How the web UI shows a security warning of the engine: the server it is about, what is wrong and where the doc explains it */
export interface SecurityWarningDisplay {
  serverKey: string;
  messageKey: string;
  helpKey: string;
  /** The page of the doc (and its section) explaining how to fix it */
  helpPath: string;
}

export const SECURITY_WARNING_DISPLAY: Record<SecurityWarning, SecurityWarningDisplay> = {
  'web-server-http': {
    serverKey: 'security-warnings.web-server',
    messageKey: 'security-warnings.web-server-http',
    helpKey: 'security-warnings.help-http',
    helpPath: 'guide/engine/engine-settings#https'
  },
  'web-server-self-signed': {
    serverKey: 'security-warnings.web-server',
    messageKey: 'security-warnings.web-server-self-signed',
    helpKey: 'security-warnings.help-self-signed',
    helpPath: 'guide/engine/engine-settings#replacing-the-self-signed-certificate'
  },
  'proxy-server-http': {
    serverKey: 'security-warnings.proxy-server',
    messageKey: 'security-warnings.proxy-server-http',
    helpKey: 'security-warnings.help-http',
    helpPath: 'guide/engine/engine-settings#proxy-server-https'
  },
  'proxy-server-self-signed': {
    serverKey: 'security-warnings.proxy-server',
    messageKey: 'security-warnings.proxy-server-self-signed',
    helpKey: 'security-warnings.help-self-signed',
    // the clients of the proxy server trust a certificate otherwise than browsers
    helpPath: 'guide/engine/engine-settings#proxy-server-https'
  }
};

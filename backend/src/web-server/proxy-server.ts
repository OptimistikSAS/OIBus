import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type * as stream from 'node:stream';
import tls from 'node:tls';

import argon2 from 'argon2';

import { isHttpsProxyUrl, isValidProxyUrl } from '../../shared/model/connector/proxy.model';
import type { WebServerHttpsSettings } from '../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type { EngineSettings } from '../model/engine.model';
import { encryptionService } from '../service/encryption.service';
import { loggerService } from '../service/logger/logger.service';
import { AddressAllowList } from '../service/utils';
import type { TlsProbeTarget, TlsTrust, TrustStore } from '../service/utils-tls';
import { isCertificateError, TlsServerTrust } from '../service/utils-tls';

/** How long connecting to the upstream proxy may take, when testing it */
const UPSTREAM_PROXY_TEST_TIMEOUT = 10_000;

type ForwardSettings = EngineSettings['proxyServer']['forward'];

/**
 * The headers that describe one connection, not the exchange (RFC 9110, section 7.6.1): a proxy does not pass them on.
 * Proxy-Authorization holds the credentials of a client for this proxy, Proxy-Authenticate asks this proxy for its own.
 */
const HOP_BY_HOP_HEADERS = [
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade'
];

/** The headers of a request or a response without those that describe one connection, and those its Connection header names */
export const withoutHopByHopHeaders = (headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders => {
  const connectionHeaders = (headers.connection ?? '').split(',').map(name => name.trim().toLowerCase());
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !HOP_BY_HOP_HEADERS.includes(name) && !connectionHeaders.includes(name))
  );
};

/** The name a TLS client sends the server (SNI): none for an IP address */
const toServerName = (hostname: string): string | undefined => (net.isIP(hostname) ? undefined : hostname);

/** Where the certificate of an `https://` upstream proxy is read (see `probeTlsServer`), `null` for an `http://` one */
export const toUpstreamProxyProbeTarget = (url: string | null): TlsProbeTarget | null =>
  url && isHttpsProxyUrl(url) ? { url, defaultPort: 443, proxy: null, timeoutMs: UPSTREAM_PROXY_TEST_TIMEOUT } : null;

/**
 * The validation of the certificate of an `https://` upstream proxy, from the forward proxy settings, and from the identity
 * trusted in their form when testing them (not saved yet)
 */
export const toUpstreamProxyTrust = (
  forward: Pick<ForwardSettings, 'url' | 'certificateValidation' | 'trustedCertificateId'>,
  store: TrustStore,
  formIdentity: ServerIdentity | null = null
): TlsServerTrust =>
  new TlsServerTrust(
    () => ({ certificateValidation: forward.certificateValidation, trustedCertificateId: forward.trustedCertificateId }),
    () => formIdentity,
    store,
    () => toUpstreamProxyProbeTarget(forward.url),
    // the forward proxy keeps nothing pending: the user tests it in its settings to review the identity of the upstream proxy
    () => undefined
  );

/**
 * The URL of the upstream proxy, which must be an `http://` or `https://` one, as the proxies of the connectors (see
 * `PROXY_URL_PATTERN`): the settings saved before the URL was validated may hold another one
 * @throws Error when the upstream proxy has no URL, or not an `http://` or `https://` one
 */
export const toUpstreamProxyUrl = (url: string | null | undefined): URL => {
  if (!url) {
    throw new Error('Upstream proxy URL not specified');
  }
  if (!isValidProxyUrl(url)) {
    throw new Error(`Upstream proxy URL "${url}" must start with http:// or https://`);
  }
  return new URL(url);
};

/**
 * Opens a connection to the upstream proxy: with TLS for an `https://` proxy, validating its certificate with the options
 * `getTrust` gives
 */
export const connectToUpstreamProxy = (proxyUrl: URL, getTrust: () => TlsTrust, onConnect: () => void): net.Socket => {
  if (proxyUrl.protocol === 'https:') {
    return tls.connect(
      {
        host: proxyUrl.hostname,
        port: Number(proxyUrl.port || 443),
        servername: toServerName(proxyUrl.hostname),
        ...getTrust()
      },
      onConnect
    );
  }
  return net.createConnection({ host: proxyUrl.hostname, port: Number(proxyUrl.port || 80) }, onConnect);
};

/**
 * Tests the connection to the upstream proxy: it is reached, and with TLS, its certificate validates. Nothing is sent to it,
 * its credentials included.
 */
export const testUpstreamProxyConnection = (url: string, trust: TlsTrust): Promise<void> =>
  new Promise((resolve, reject) => {
    const socket = connectToUpstreamProxy(
      toUpstreamProxyUrl(url),
      () => trust,
      () => {
        socket.end();
        resolve();
      }
    );
    socket.setTimeout(UPSTREAM_PROXY_TEST_TIMEOUT, () => {
      socket.destroy();
      reject(new Error(`Connection to the upstream proxy ${url} timed out after ${UPSTREAM_PROXY_TEST_TIMEOUT} ms`));
    });
    socket.on('error', reject);
  });

/**
 * The proxy server of OIBus, serving HTTP, or HTTPS with a certificate of the store. It forwards the requests to their
 * target, or to an upstream proxy, reached with TLS when its URL is `https://`.
 */
export default class ProxyServer {
  private readonly _logger = loggerService.createChildLogger('internal');
  private webServer: http.Server | null = null;
  private allowList = new AddressAllowList([]);
  private settings: EngineSettings['proxyServer'] | null = null;
  // The last password that matched the one of the settings, as a digest that can not be computed without the key of this
  // process: only one password matches, so one entry is enough
  private readonly digestKey = randomBytes(32);
  private verifiedPassword: { digest: Buffer; expiresAt: number } | null = null;
  // Not the one of the web server: the failures on one do not block the other
  private authenticationLimiter = this.createAuthenticationLimiter();

  private readonly ignoreIpFilters: boolean;
  private readonly getCredentials: (https: WebServerHttpsSettings) => { cert: string; key: string };
  private readonly trustStore: TrustStore;

  /**
   * @param getCredentials the certificate (followed by its CA chain) and private key of the store to serve HTTPS with
   * @param trustStore where the certificate an `https://` upstream proxy is validated against is read
   */
  constructor(
    ignoreIpFilters: boolean,
    getCredentials: (https: WebServerHttpsSettings) => { cert: string; key: string },
    trustStore: TrustStore
  ) {
    this.ignoreIpFilters = ignoreIpFilters;
    this.getCredentials = getCredentials;
    this.trustStore = trustStore;
  }

  start(settings: EngineSettings['proxyServer']): void {
    this.settings = settings;
    this.allowList = new AddressAllowList(settings.allowedAddresses.map(allowed => allowed.address));
    if (this.settings.enabled) {
      this.initWebServer(this.settings.port!, this.settings.https);
    }
  }

  /**
   * Stop the web server
   */
  stop(): void {
    this.webServer?.close();
    this.verifiedPassword = null;
  }

  private createAuthenticationLimiter(): AuthenticationLimiter {
    return new AuthenticationLimiter(undefined, (ip, retryAfter) =>
      this._logger.warn(
        `Too many failed authentications on the proxy server from IP ${ip}. Next attempts refused for ${retryAfter} seconds`
      )
    );
  }

  /**
   * Initialize webserver
   */
  private initWebServer(port: number, httpsSettings: WebServerHttpsSettings) {
    let server: http.Server;
    if (httpsSettings.enabled) {
      try {
        server = https.createServer(this.getCredentials(httpsSettings));
      } catch (error: unknown) {
        // a client set up for HTTPS could not use a proxy server falling back to HTTP
        this._logger.error(`Proxy server not started: cannot serve HTTPS with its certificate: ${(error as Error).message}`);
        return;
      }
    } else {
      server = http.createServer();
    }
    const protocol = httpsSettings.enabled ? 'HTTPS' : 'HTTP';
    this.webServer = server.listen(port, () => {
      this._logger.info(`Start proxy server on port ${port} (${protocol}).`);
    });

    this.webServer.on(
      'request',
      (req, res) => void this.handleHttpRequest(req, res).catch(err => this._logger.error((err as Error).message))
    );
    this.webServer.on(
      'connect',
      (req, socket, head) =>
        void this.handleHttpsRequest(req, socket as stream.Duplex, head as Buffer).catch(err => this._logger.error((err as Error).message))
    );

    // Listen for the `error` event on `webserver`.
    this.webServer.on('error', (err: Error) => {
      this._logger.error(err.message);
    });
  }

  private async handleHttpRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const ipAllowed = this.isIpAddressAllowed(req);
    if (!ipAllowed) {
      res.writeHead(403, { 'Content-Type': 'text/plain' });
      res.end('Forbidden');
      return;
    }

    const { authenticated, retryAfter } = await this.authenticateClient(req);
    if (req.socket.destroyed) {
      // the client left during the credentials check
      return;
    }
    if (retryAfter > 0) {
      res.writeHead(429, { 'Retry-After': retryAfter.toString() });
      res.end('Too Many Requests');
      return;
    }
    if (!authenticated) {
      res.writeHead(407, { 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' });
      res.end('Proxy Authentication Required');
      return;
    }

    this._logger.trace(`Forward ${req.method} request to ${req.url} from IP ${req.socket.remoteAddress}`);
    removeProxyOnlyHeaders(req.headers);

    if (this.settings?.forward?.enabled) {
      this.handleHttpRequestViaUpstreamProxy(req, res);
      return;
    }

    this.forwardHttpRequest(req, res);
  }

  /** Sends a request to the absolute URL a client gives its proxy (`GET http://host/path`) */
  private forwardHttpRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const target = URL.parse(req.url!);
    if (target?.protocol !== 'http:' && target?.protocol !== 'https:') {
      res.writeHead(400, { 'Content-Type': 'text/plain' });
      res.end('Bad Request');
      return;
    }
    const options: http.RequestOptions = { method: req.method, headers: { ...withoutHopByHopHeaders(req.headers), host: target.host } };
    const targetReq = target.protocol === 'https:' ? https.request(target, options) : http.request(target, options);
    this.relay(req, res, targetReq, error => this._logger.error(`Proxy server error: ${error.message}`));
  }

  /**
   * Sends the request of a client with `targetReq`, and its response back, without the headers that describe one
   * connection. Answers 502 when the request fails, and stops it when the client leaves before the end.
   */
  private relay(req: http.IncomingMessage, res: http.ServerResponse, targetReq: http.ClientRequest, logError: (error: Error) => void) {
    let clientLeft = false;
    targetReq.on('response', (targetRes: http.IncomingMessage) => {
      if (targetRes.statusMessage) {
        res.statusMessage = targetRes.statusMessage;
      }
      res.writeHead(targetRes.statusCode!, withoutHopByHopHeaders(targetRes.headers));
      // the target closing in the middle of the body: the client must not wait for the rest
      targetRes.on('error', error => {
        if (!clientLeft) {
          logError(error);
          res.destroy();
        }
      });
      targetRes.pipe(res);
    });
    targetReq.on('error', error => {
      if (clientLeft) {
        // the request was stopped below
        return;
      }
      logError(error);
      if (!res.headersSent) {
        res.writeHead(502);
      }
      res.end();
    });
    res.on('close', () => {
      if (!res.writableFinished) {
        clientLeft = true;
        targetReq.destroy();
      }
    });
    req.pipe(targetReq);
  }

  private handleHttpRequestViaUpstreamProxy(req: http.IncomingMessage, res: http.ServerResponse) {
    try {
      const proxyUrl = toUpstreamProxyUrl(this.settings!.forward.url);
      const headers = withoutHopByHopHeaders(req.headers);
      if (this.settings!.forward!.username) {
        const cred = Buffer.from(
          `${this.settings!.forward!.username}:${encryptionService.decryptText(this.settings!.forward.password)}`
        ).toString('base64');
        headers['Proxy-Authorization'] = `Basic ${cred}`;
      }
      const secure = proxyUrl.protocol === 'https:';
      const options: https.RequestOptions = {
        host: proxyUrl.hostname,
        port: Number(proxyUrl.port || (secure ? 443 : 80)),
        method: req.method,
        path: req.url,
        headers,
        ...(secure ? { ...this.upstreamTls(), servername: toServerName(proxyUrl.hostname) } : {})
      };
      const upstreamReq = secure ? https.request(options) : http.request(options);
      this.relay(req, res, upstreamReq, error => this.logUpstreamError(error));
    } catch (error: unknown) {
      this._logger.error(`Proxy server error: ${(error as Error).message}`);
      res.writeHead(500);
      res.end();
    }
  }

  private async handleHttpsRequest(req: http.IncomingMessage, clientSocket: stream.Duplex, head: Buffer): Promise<void> {
    // The HTTP server no longer handles the errors of a socket given to a CONNECT listener: without this listener, registered
    // before any write or await, a client dropping its connection would raise an unhandled error and stop OIBus
    let remoteSocket: net.Socket | null = null;
    clientSocket.on('error', error => {
      this._logger.error(`Proxy server error on client socket: ${error.message}`);
      remoteSocket?.end();
    });

    const ipAllowed = this.isIpAddressAllowed(req);
    if (!ipAllowed) {
      this.refuseTunnel(clientSocket, `HTTP/${req.httpVersion} 403 Forbidden\r\n\r\n`);
      return;
    }

    const { authenticated, retryAfter } = await this.authenticateClient(req);
    if (clientSocket.destroyed) {
      // the client left during the credentials check
      return;
    }
    if (retryAfter > 0) {
      this.refuseTunnel(clientSocket, `HTTP/${req.httpVersion} 429 Too Many Requests\r\nRetry-After: ${retryAfter}\r\n\r\n`);
      return;
    }
    if (!authenticated) {
      this.refuseTunnel(
        clientSocket,
        `HTTP/${req.httpVersion} 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="OIBus Proxy"\r\n\r\n`
      );
      return;
    }

    if (this.settings?.forward?.enabled) {
      remoteSocket = this.handleHttpsRequestViaUpstreamProxy(req, clientSocket, head);
      return;
    }

    try {
      const [targetDomain, targetPort] = req.url!.split(':');
      this._logger.trace(`Forward ${req.method} request to ${req.url} from IP ${req.socket.remoteAddress}`);

      // Create a new secure socket connection to the target
      const targetSocket = net.createConnection({ host: targetDomain, port: Number(targetPort) }, () => {
        targetSocket.write(head);
        // Let the client know the connection is established
        clientSocket.write(`HTTP/${req.httpVersion} 200 Connection established\r\n\r\n`);

        // Use pipe to handle data flow in both directions
        clientSocket.pipe(targetSocket).pipe(clientSocket);
      });
      remoteSocket = targetSocket;

      targetSocket.on('error', error => {
        this._logger.error(`Proxy server error on target socket: ${error.message}`);
        clientSocket.write(`HTTP/${req.httpVersion} 500 Connection error\r\n\r\n`);
        clientSocket.end();
      });
    } catch (error: unknown) {
      this._logger.error(`Proxy server error: ${(error as Error).message}`);
    }
  }

  /** Answers a refusal, and discards what the client already sent: its end would not be read otherwise, and its socket never closed */
  private refuseTunnel(clientSocket: stream.Duplex, answer: string): void {
    clientSocket.write(answer);
    clientSocket.end();
    clientSocket.resume();
  }

  /** Returns the socket to the upstream proxy, that the caller ends when the client socket fails, or null when it can not be created */
  private handleHttpsRequestViaUpstreamProxy(req: http.IncomingMessage, clientSocket: stream.Duplex, head: Buffer): net.Socket | null {
    try {
      const proxyUrl = toUpstreamProxyUrl(this.settings!.forward.url);
      this._logger.trace(`Forward ${req.method} request to ${req.url} via upstream proxy ${this.settings!.forward.url!}`);

      const upstreamSocket = connectToUpstreamProxy(
        proxyUrl,
        () => this.upstreamTls(),
        () => {
          let authHeader = '';
          if (this.settings?.forward?.username) {
            const cred = Buffer.from(
              `${this.settings!.forward!.username}:${encryptionService.decryptText(this.settings!.forward.password)}`
            ).toString('base64');
            authHeader = `Proxy-Authorization: Basic ${cred}\r\n`;
          }
          upstreamSocket.write(`CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n${authHeader}\r\n`);
        }
      );

      let headerBuffer = '';
      const onData = (chunk: Buffer) => {
        headerBuffer += chunk.toString('binary');
        const headerEnd = headerBuffer.indexOf('\r\n\r\n');
        if (headerEnd === -1) return;
        upstreamSocket.removeListener('data', onData);
        if (headerBuffer.startsWith('HTTP/') && headerBuffer.includes(' 200 ')) {
          clientSocket.write(`HTTP/${req.httpVersion} 200 Connection established\r\n\r\n`);
          upstreamSocket.write(head);
          clientSocket.pipe(upstreamSocket).pipe(clientSocket);
        } else {
          this._logger.error(`Upstream proxy rejected CONNECT to ${req.url}`);
          clientSocket.write(`HTTP/${req.httpVersion} 502 Bad Gateway\r\n\r\n`);
          clientSocket.end();
          upstreamSocket.end();
        }
      };
      upstreamSocket.on('data', onData);

      upstreamSocket.on('error', error => {
        upstreamSocket.removeListener('data', onData);
        this.logUpstreamError(error);
        clientSocket.write(`HTTP/${req.httpVersion} 502 Bad Gateway\r\n\r\n`);
        clientSocket.end();
      });
      return upstreamSocket;
    } catch (error: unknown) {
      // e.g. the certificate the upstream proxy is validated against was revoked: the client is answered, not left waiting
      this.logUpstreamError(error as Error);
      clientSocket.write(`HTTP/${req.httpVersion} 502 Bad Gateway\r\n\r\n`);
      clientSocket.end();
    }
  }

  /** The TLS options validating the certificate of an `https://` upstream proxy, read from the store at each connection */
  private upstreamTls(): TlsTrust {
    return toUpstreamProxyTrust(this.settings!.forward, this.trustStore).tls();
  }

  /** Logs why the upstream proxy could not be reached, telling how to trust its certificate when it does not validate */
  private logUpstreamError(error: Error) {
    if (isCertificateError(error)) {
      this._logger.error(
        `The certificate of the upstream proxy ${this.settings!.forward.url} does not validate (${error.message}): test the forward ` +
          'proxy in the proxy server settings to review its certificate and trust it'
      );
      return;
    }
    this._logger.error(`Upstream proxy error: ${error.message}`);
  }

  private async isClientAuthenticated(req: http.IncomingMessage): Promise<boolean> {
    if (!this.settings!.username) {
      return { authenticated: true, retryAfter: 0 };
    }
    const authHeader = req.headers['proxy-authorization'];
    if (!authHeader || !authHeader.startsWith('Basic ')) {
      return { authenticated: false, retryAfter: 0 };
    }
    const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
    const colonIndex = decoded.indexOf(':');
    if (colonIndex === -1) {
      return { authenticated: false, retryAfter: 0 };
    }
    const username = decoded.slice(0, colonIndex);
    const password = decoded.slice(colonIndex + 1);
    try {
      // The recently verified password goes through the limiter too: accepting it from a blocked address would let this address
      // go on guessing. It does not count as a failure, and hardly takes any time
      const { result, retryAfter } = await this.authenticationLimiter.attempt(req.socket.remoteAddress ?? '', username, async () => {
        if (req.socket.destroyed) {
          throw new Error('The client left before its credentials were checked');
        }
        return (await this.verifyCredentials(username, password)) || null;
      });
      return { authenticated: result !== null, retryAfter };
    } catch {
      // A check that could not be done does not count as a failure
      return { authenticated: false, retryAfter: 0 };
    }
  }

  private async verifyCredentials(username: string, password: string): Promise<boolean> {
    const { username: expectedUsername, password: hash } = this.settings!;
    if (username !== expectedUsername) {
      // A wrong username takes as long as a wrong password, not to reveal the right one
      await argon2.verify(hash!, password);
      return false;
    }
    return this.verifyPassword(hash!, password);
  }

  /** Verifies a password against its argon2 hash, unless it was successfully verified against the same hash recently */
  private async verifyPassword(hash: string, password: string): Promise<boolean> {
    // The digest covers the hash: a verification that ends after the settings changed is not reused with the new ones
    const digest = createHmac('sha256', this.digestKey).update(`${hash}\n${password}`).digest();
    const verified = this.verifiedPassword;
    if (verified && DateTime.now().toMillis() < verified.expiresAt && timingSafeEqual(verified.digest, digest)) {
      return true;
    }
    if (!(await argon2.verify(hash, password))) {
      return false;
    }
    this.verifiedPassword = { digest, expiresAt: DateTime.now().toMillis() + VERIFIED_PASSWORD_LIFETIME };
    return true;
  }

  private isIpAddressAllowed(req: http.IncomingMessage) {
    const clientIpAddress = req.socket.remoteAddress;

    if (this.ignoreIpFilters) {
      return true;
    }
    // IP Address filtering
    if (!clientIpAddress) {
      this._logger.trace(`Client IP address is not provided. HTTP incoming message ${req.method} to ${req.url} is ignored `);
      return false;
    }

    if (!this.allowList.allows(clientIpAddress)) {
      this._logger.trace(`Ignore ${req.method} request to ${req.url} from IP ${clientIpAddress}`);
      return false;
    }

    return true;
  }
}

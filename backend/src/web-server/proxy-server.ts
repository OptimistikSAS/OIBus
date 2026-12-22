import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import type * as stream from 'node:stream';
import tls from 'node:tls';

import argon2 from 'argon2';
import { DateTime } from 'luxon';

import { isHttpsProxyUrl, isValidProxyUrl } from '../../shared/model/connector/proxy.model';
import type { WebServerHttpsSettings } from '../../shared/model/domain/engine.model';
import type { ServerIdentity } from '../../shared/model/domain/server-identity.model';

import type { EngineSettings, ServedProtocol } from '../model/engine.model';
import { encryptionService } from '../service/encryption.service';
import { loggerService } from '../service/logger/logger.service';
import { AddressAllowList } from '../service/utils';
import { isSelfSignedCertificate } from '../service/utils-certificate';
import type { TlsProbeTarget, TlsTrust, TrustStore } from '../service/utils-tls';
import { isCertificateError, TlsServerTrust } from '../service/utils-tls';
import AuthenticationLimiter from './middlewares/authentication-limiter';
import type { ProxyTarget } from './proxy-destinations';
import { DestinationAllowList, LoopbackDestinationError, parseConnectTarget, parseHttpTarget, toGuardedLookup } from './proxy-destinations';
import { SERVER_TLS_OPTIONS } from './server-tls';

/** How much of the username of a client is logged */
const MAX_LOGGED_USER_LENGTH = 64;

/** How long connecting to the upstream proxy may take, when testing it */
const UPSTREAM_PROXY_TEST_TIMEOUT = 10_000;

/** How long a password is accepted without verifying its argon2 hash again, which takes tens of milliseconds, in ms */
const VERIFIED_PASSWORD_LIFETIME = 60_000;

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

/** The headers passed on even when the Connection header names them: without them, the message would be read differently */
const REQUIRED_HEADERS = ['host', 'content-length'];

/** The headers of a request or a response without those that describe one connection, and those its Connection header names */
export const withoutHopByHopHeaders = (headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders => {
  const connectionHeaders = (headers.connection ?? '')
    .split(',')
    .map(name => name.trim().toLowerCase())
    .filter(name => !REQUIRED_HEADERS.includes(name));
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => !HOP_BY_HOP_HEADERS.includes(name) && !connectionHeaders.includes(name))
  );
};

/**
 * The headers of a request to send to its target. Transfer-Encoding, which delimits its body, is kept: Node.js does not add
 * it to the methods that usually have none (GET, DELETE…)
 */
const toForwardedRequestHeaders = (headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders => ({
  ...withoutHopByHopHeaders(headers),
  ...(headers['transfer-encoding'] ? { 'transfer-encoding': headers['transfer-encoding'] } : {})
});

/** Why the proxy server refuses a request, and the status it answers */
interface Refusal {
  status: 400 | 403 | 407 | 429;
  reason: string;
  /** The headers of the answer, besides its type */
  headers?: Record<string, string>;
}

const AUTHENTICATION_CHALLENGE = { 'Proxy-Authenticate': 'Basic realm="OIBus Proxy"' };

/** The username and password of the `Proxy-Authorization: Basic` header of a request, null without one */
export const readProxyCredentials = (req: http.IncomingMessage): { username: string; password: string } | null => {
  const authHeader = req.headers['proxy-authorization'];
  if (!authHeader?.startsWith('Basic ')) {
    return null;
  }
  const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8');
  const colonIndex = decoded.indexOf(':');
  if (colonIndex === -1) {
    return null;
  }
  return { username: decoded.slice(0, colonIndex), password: decoded.slice(colonIndex + 1) };
};

/** A target as logged: `host:port`, `[ipv6]:port` (never the path nor the query of a URL, which may hold secrets) */
const toTargetLabel = (target: ProxyTarget | null): string =>
  !target ? 'an invalid target' : `${target.host.includes(':') ? `[${target.host}]` : target.host}:${target.port}`;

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
  private destinations = new DestinationAllowList([]);
  private settings: EngineSettings['proxyServer'] | null = null;
  private _served: ServedProtocol | null = null;
  // Bumped at each start and stop: the listen callback of a server stopped meanwhile records nothing
  private serverGeneration = 0;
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
    this.destinations = new DestinationAllowList(settings.allowedDestinations);
    this.verifiedPassword = null;
    // The failures with the previous credentials do not count against the new ones
    this.authenticationLimiter = this.createAuthenticationLimiter();
    if (this.settings.enabled) {
      if (!settings.username) {
        // enabled before authentication was required: it keeps working until its settings are saved again
        this._logger.warn('The proxy server accepts clients without authentication: set a username and a password in its settings');
      }
      this.initWebServer(this.settings.port!, this.settings.https);
    }
  }

  /**
   * Stop the web server
   */
  stop(): void {
    this.webServer?.close();
    this.serverGeneration++;
    this._served = null;
    this.verifiedPassword = null;
  }

  private createAuthenticationLimiter(): AuthenticationLimiter {
    return new AuthenticationLimiter({
      perAddressOnly: true,
      onBlock: (ip, retryAfter) =>
        this._logger.warn(
          `Too many failed authentications on the proxy server from IP ${ip}. Next attempts refused for ${retryAfter} seconds`
        )
    });
  }

  /** What the proxy server serves since it started listening, null while it does not listen */
  get served(): ServedProtocol | null {
    return this._served;
  }

  /**
   * Initialize webserver
   */
  private initWebServer(port: number, httpsSettings: WebServerHttpsSettings) {
    let server: http.Server;
    let selfSigned = false;
    if (httpsSettings.enabled) {
      try {
        const credentials = this.getCredentials(httpsSettings);
        selfSigned = isSelfSignedCertificate(credentials.cert);
        server = https.createServer({ ...credentials, ...SERVER_TLS_OPTIONS });
      } catch (error: unknown) {
        // a client set up for HTTPS could not use a proxy server falling back to HTTP
        this._logger.error(`Proxy server not started: cannot serve HTTPS with its certificate: ${(error as Error).message}`);
        return;
      }
    } else {
      server = http.createServer();
    }
    const protocol = httpsSettings.enabled ? 'HTTPS' : 'HTTP';
    const generation = ++this.serverGeneration;
    this.webServer = server.listen(port, () => {
      if (generation !== this.serverGeneration) return;
      this._logger.info(`Start proxy server on port ${port} (${protocol}).`);
      this._served = httpsSettings.enabled
        ? { protocol: 'https', certificateId: httpsSettings.certificateId!, selfSigned }
        : { protocol: 'http' };
      if (!httpsSettings.enabled) {
        this._logger.warn(
          'The proxy server serves HTTP: its clients send their credentials in clear. Enable HTTPS in the proxy server settings'
        );
      } else if (selfSigned) {
        this._logger.warn(
          'The proxy server serves HTTPS with a self-signed certificate: its clients cannot validate it unless they trust it ' +
            'explicitly. Import a certificate issued by a certification authority they trust, with its private key, and select ' +
            'it in the proxy server settings'
        );
      }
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
    const target = parseHttpTarget(req.url);
    const { user, refusal } = await this.authorize(req, target);
    if (req.socket.destroyed) {
      // the client left during the credentials check
      return;
    }
    if (refusal) {
      this.logRefusal(req, target, user, refusal.reason);
      res.writeHead(refusal.status, { 'Content-Type': 'text/plain', ...refusal.headers });
      res.end(http.STATUS_CODES[refusal.status]);
      return;
    }

    if (this.settings?.forward?.enabled) {
      this.logAllowed(req, target, user, true);
      this.handleHttpRequestViaUpstreamProxy(req, res);
      return;
    }

    this.logAllowed(req, target, user, false);
    this.forwardHttpRequest(req, res, target!, user);
  }

  /** Sends a request to the absolute URL a client gives its proxy (`GET http://host/path`) */
  private forwardHttpRequest(req: http.IncomingMessage, res: http.ServerResponse, target: ProxyTarget & { url: URL }, user: string | null) {
    const options: http.RequestOptions = {
      method: req.method,
      headers: { ...toForwardedRequestHeaders(req.headers), host: target.url.host },
      lookup: toGuardedLookup(this.destinations, target.port)
    };
    const targetReq = target.url.protocol === 'https:' ? https.request(target.url, options) : http.request(target.url, options);
    this.relay(req, res, targetReq, error => {
      if (error instanceof LoopbackDestinationError) {
        this.logRefusal(req, target, user, error.message);
        return;
      }
      this._logger.error(`Proxy server error: ${error.message}`);
    });
  }

  /**
   * Sends the request of a client with `targetReq`, and its response back, without the headers that describe one
   * connection. Answers 502 when the request fails or the status of its response is not valid, and stops it when the client
   * leaves before the end.
   */
  private relay(req: http.IncomingMessage, res: http.ServerResponse, targetReq: http.ClientRequest, logError: (error: Error) => void) {
    let stopped = false;
    const fail = (error: Error) => {
      if (stopped) {
        // the client left, or this failure was already handled: the target can raise an error for its request and its response
        return;
      }
      stopped = true;
      logError(error);
      if (res.headersSent) {
        // the response is already partly sent: closing the connection tells the client that it is incomplete
        res.destroy();
        return;
      }
      res.writeHead(error instanceof LoopbackDestinationError ? 403 : 502);
      res.end();
    };
    targetReq.on('response', (targetRes: http.IncomingMessage) => {
      targetRes.on('error', fail);
      // Node.js reads statuses and reasons that it throws on when writing them
      if (targetRes.statusCode! < 100) {
        fail(new Error(`invalid status ${targetRes.statusCode} in the response`));
        targetReq.destroy();
        return;
      }
      // eslint-disable-next-line no-control-regex
      const statusMessage = targetRes.statusMessage?.replace(/[\x00-\x1f\x7f]/g, '');
      if (statusMessage) {
        res.statusMessage = statusMessage;
      }
      res.writeHead(targetRes.statusCode!, withoutHopByHopHeaders(targetRes.headers));
      targetRes.pipe(res);
    });
    targetReq.on('error', fail);
    res.on('close', () => {
      if (!res.writableFinished) {
        stopped = true;
        targetReq.destroy();
      }
    });
    req.pipe(targetReq);
  }

  private handleHttpRequestViaUpstreamProxy(req: http.IncomingMessage, res: http.ServerResponse) {
    try {
      const proxyUrl = toUpstreamProxyUrl(this.settings!.forward.url);
      const headers = toForwardedRequestHeaders(req.headers);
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

    const target = parseConnectTarget(req.url);
    const { user, refusal } = await this.authorize(req, target);
    if (clientSocket.destroyed) {
      // the client left during the credentials check
      return;
    }
    if (refusal) {
      this.logRefusal(req, target, user, refusal.reason);
      const headers = Object.entries(refusal.headers ?? {}).map(([name, value]) => `${name}: ${value}\r\n`);
      clientSocket.write(`HTTP/${req.httpVersion} ${refusal.status} ${http.STATUS_CODES[refusal.status]}\r\n${headers.join('')}\r\n`);
      clientSocket.end();
      // Discards what the client already sent: its end would not be read otherwise, and its socket never closed
      clientSocket.resume();
      return;
    }

    if (this.settings?.forward?.enabled) {
      this.logAllowed(req, target, user, true);
      remoteSocket = this.handleHttpsRequestViaUpstreamProxy(req, clientSocket, head);
      return;
    }

    this.logAllowed(req, target, user, false);
    try {
      // Create a new socket connection to the target
      const targetSocket = net.createConnection(
        { host: target!.host, port: target!.port, lookup: toGuardedLookup(this.destinations, target!.port) },
        () => {
          targetSocket.write(head);
          // Let the client know the connection is established
          clientSocket.write(`HTTP/${req.httpVersion} 200 Connection established\r\n\r\n`);

          // Use pipe to handle data flow in both directions
          clientSocket.pipe(targetSocket).pipe(clientSocket);
        }
      );
      remoteSocket = targetSocket;

      targetSocket.on('error', error => {
        if (error instanceof LoopbackDestinationError) {
          this.logRefusal(req, target, user, error.message);
          clientSocket.write(`HTTP/${req.httpVersion} 403 Forbidden\r\n\r\n`);
          clientSocket.end();
          return;
        }
        this._logger.error(`Proxy server error on target socket: ${error.message}`);
        clientSocket.write(`HTTP/${req.httpVersion} 500 Connection error\r\n\r\n`);
        clientSocket.end();
      });
    } catch (error: unknown) {
      this._logger.error(`Proxy server error: ${(error as Error).message}`);
    }
  }

  /** Returns the socket to the upstream proxy, that the caller ends when the client socket fails, or null when it can not be created */
  private handleHttpsRequestViaUpstreamProxy(req: http.IncomingMessage, clientSocket: stream.Duplex, head: Buffer): net.Socket | null {
    try {
      const proxyUrl = toUpstreamProxyUrl(this.settings!.forward.url);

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
      return null;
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

  /**
   * Checks, in this order, that the client may reach the proxy server (its address), who it is (its credentials), and that
   * the request goes to an allowed destination
   * @returns the user the client authenticates as (null without authentication, or the username it claimed when refused
   * before), and why the request is refused, if it is
   */
  private async authorize(
    req: http.IncomingMessage,
    target: ProxyTarget | null
  ): Promise<{ user: string | null; refusal: Refusal | null }> {
    const credentials = readProxyCredentials(req);
    const user = this.settings!.username ? (credentials?.username ?? null) : null;
    if (!this.isIpAddressAllowed(req)) {
      return { user, refusal: { status: 403, reason: 'address not allowed' } };
    }
    if (this.settings!.username) {
      if (!credentials) {
        return { user, refusal: { status: 407, reason: 'authentication required', headers: AUTHENTICATION_CHALLENGE } };
      }
      const { authenticated, retryAfter } = await this.authenticate(req, credentials);
      if (retryAfter > 0) {
        return {
          user,
          refusal: { status: 429, reason: 'too many failed authentications', headers: { 'Retry-After': retryAfter.toString() } }
        };
      }
      if (!authenticated) {
        return { user, refusal: { status: 407, reason: 'wrong credentials', headers: AUTHENTICATION_CHALLENGE } };
      }
    }
    if (!target) {
      return { user, refusal: { status: 400, reason: 'invalid target' } };
    }
    if (!this.destinations.allows(target.host, target.port)) {
      return { user, refusal: { status: 403, reason: 'destination not allowed' } };
    }
    return { user, refusal: null };
  }

  /**
   * Checks the credentials of a request, unless its address had too many failures: retryAfter is then the number of seconds
   * to wait before trying again
   */
  private async authenticate(
    req: http.IncomingMessage,
    { username, password }: { username: string; password: string }
  ): Promise<{ authenticated: boolean; retryAfter: number }> {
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

  /**
   * Who asks for what, as logged: never the credentials, nor more of a URL than its host and port. The user, claimed by the
   * client when it is refused, is quoted (its control characters escaped) and cut, to fit on one line.
   */
  private describeRequest(req: http.IncomingMessage, target: ProxyTarget | null, user: string | null): string {
    const quotedUser =
      user === null ? null : JSON.stringify(user.length > MAX_LOGGED_USER_LENGTH ? `${user.slice(0, MAX_LOGGED_USER_LENGTH)}…` : user);
    const client = `${req.socket.remoteAddress ?? 'unknown address'} (${quotedUser === null ? 'anonymous' : `user ${quotedUser}`})`;
    return `${req.method} ${toTargetLabel(target)} from ${client}`;
  }

  private logAllowed(req: http.IncomingMessage, target: ProxyTarget | null, user: string | null, viaUpstreamProxy: boolean) {
    this._logger.trace(
      `Proxy server: ${this.describeRequest(req, target, user)} allowed${viaUpstreamProxy ? ', forwarded to the upstream proxy' : ''}`
    );
  }

  private logRefusal(req: http.IncomingMessage, target: ProxyTarget | null, user: string | null, reason: string) {
    this._logger.trace(`Proxy server: ${this.describeRequest(req, target, user)} refused: ${reason}`);
  }

  private isIpAddressAllowed(req: http.IncomingMessage) {
    const clientIpAddress = req.socket.remoteAddress;

    if (this.ignoreIpFilters) {
      return true;
    }
    return !!clientIpAddress && this.allowList.allows(clientIpAddress);
  }
}

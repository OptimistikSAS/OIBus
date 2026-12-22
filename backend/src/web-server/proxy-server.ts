import http from 'node:http';
import * as stream from 'node:stream';
import net from 'node:net';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import httpProxy from 'http-proxy';
import argon2 from 'argon2';
import { DateTime } from 'luxon';
import { testIPOnFilter } from '../service/utils';
import { loggerService } from '../service/logger/logger.service';
import { EngineSettings } from '../model/engine.model';
import { encryptionService } from '../service/encryption.service';
import AuthenticationLimiter from './middlewares/authentication-limiter';

/** How long a password is accepted without verifying its argon2 hash again, which takes tens of milliseconds, in ms */
const VERIFIED_PASSWORD_LIFETIME = 60_000;

/**
 * The headers a client sends to this proxy server only (RFC 9110, section 7.6.1), its credentials included. Connection stays,
 * as closing the connection once answered depends on it, and so does Transfer-Encoding, which delimits the body.
 */
const PROXY_ONLY_HEADERS = ['proxy-authorization', 'proxy-connection', 'keep-alive', 'te', 'trailer', 'upgrade'];

/** The headers forwarded even when the Connection header names them: without them, the request would be read differently */
const REQUIRED_HEADERS = ['connection', 'host', 'content-length', 'transfer-encoding'];

/** Removes from a request the headers meant for this proxy server, and those its Connection header names */
const removeProxyOnlyHeaders = (headers: http.IncomingHttpHeaders): void => {
  const connectionHeaders = (headers.connection ?? '').split(',').map(name => name.trim().toLowerCase());
  for (const name of [...PROXY_ONLY_HEADERS, ...connectionHeaders.filter(header => !REQUIRED_HEADERS.includes(header))]) {
    delete headers[name];
  }
};

/**
 * Class Server - Provides the web client and establish socket connections.
 */
export default class ProxyServer {
  private readonly _logger = loggerService.createChildLogger('internal');
  private webServer: http.Server | null = null;
  private httpProxy: httpProxy | null = null;
  private ipFilters: Array<string> = [];
  private settings: EngineSettings['proxyServer'] | null = null;
  // The last password that matched the one of the settings, as a digest that can not be computed without the key of this
  // process: only one password matches, so one entry is enough
  private readonly digestKey = randomBytes(32);
  private verifiedPassword: { digest: Buffer; expiresAt: number } | null = null;
  // Not the one of the web server: the failures on one do not block the other
  private authenticationLimiter = this.createAuthenticationLimiter();

  constructor(private readonly ignoreIpFilters: boolean) {
    this.refreshIpFilters([]);
  }

  refreshIpFilters(ipFilters: Array<string>) {
    this.ipFilters = ipFilters;
  }

  start(settings: EngineSettings['proxyServer']): void {
    this.settings = settings;
    this.verifiedPassword = null;
    // The failures with the previous credentials do not count against the new ones
    this.authenticationLimiter = this.createAuthenticationLimiter();
    if (this.settings.enabled) {
      this.initHttpProxy();
      this.initWebServer(this.settings.port!);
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
   * Initialize HTTP proxy
   */
  private initHttpProxy() {
    this.httpProxy = httpProxy.createProxyServer();
    // Called before http-proxy copies the response, which it does not when an answer was already sent
    this.httpProxy.on('proxyRes', (proxyRes, _req, res) => {
      this.refuseInvalidResponse(proxyRes, res as http.ServerResponse);
    });
  }

  /**
   * Makes sure that a response can be relayed: Node.js reads statuses and reasons that it throws on when writing them, which
   * would stop OIBus. Answers 502 to an invalid status, and removes the control characters of the reason.
   * @returns whether the response was refused
   */
  private refuseInvalidResponse(proxyRes: http.IncomingMessage, res: http.ServerResponse): boolean {
    if (proxyRes.statusCode! < 100) {
      this._logger.error(`Proxy server error: invalid status ${proxyRes.statusCode} in the response`);
      proxyRes.destroy();
      res.writeHead(502);
      res.end();
      return true;
    }
    // eslint-disable-next-line no-control-regex
    proxyRes.statusMessage = proxyRes.statusMessage?.replace(/[\x00-\x1f\x7f]/g, '');
    return false;
  }

  /**
   * Initialize webserver
   */
  private initWebServer(port: number) {
    this.webServer = http.createServer().listen(port, () => {
      this._logger.info(`Start proxy server on port ${port}.`);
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

    const fail = this.createFailureHandler(res, error => `Proxy server error ${error}`);
    try {
      // The target is the whole URL: without prependPath, http-proxy would add the path of the request to the one of the target
      this.httpProxy?.web(req, res, { target: req.url, prependPath: false }, fail);
    } catch (error: unknown) {
      // The request can not even be created, with an invalid port for example
      fail(error as Error);
    }
  }

  /**
   * Creates the function to call with each error of a request sent to a target or to the upstream proxy, and calls it with those
   * of the response piped to the client. The client would wait forever otherwise: it answers 502, or closes the connection when
   * the response is already partly sent, which tells the client that it is incomplete.
   */
  private createFailureHandler(res: http.ServerResponse, toMessage: (error: Error) => string): (error: Error) => void {
    let response: http.IncomingMessage | null = null;
    let failed = false;
    const fail = (error: Error) => {
      if (failed || res.destroyed) {
        // an error is often raised by both the request and its response, and there is nobody to answer when the client has left
        return;
      }
      failed = true;
      this._logger.error(toMessage(error));
      if (res.writableEnded || response?.complete) {
        // the whole response was received, before the end of the request: the client gets it
        return;
      }
      if (res.headersSent) {
        res.destroy();
        return;
      }
      // http-proxy may already have copied the headers of the response, whose length is not the one of this answer
      res.getHeaderNames().forEach(name => res.removeHeader(name));
      res.writeHead(502, http.STATUS_CODES[502]);
      res.end();
    };
    res.once('pipe', (source: http.IncomingMessage) => {
      response = source;
      source.on('error', fail);
    });
    return fail;
  }

  private handleHttpRequestViaUpstreamProxy(req: http.IncomingMessage, res: http.ServerResponse) {
    try {
      const proxyUrl = new URL(this.settings!.forward!.url!);
      const headers: http.OutgoingHttpHeaders = { ...req.headers };
      if (this.settings!.forward!.username) {
        const cred = Buffer.from(
          `${this.settings!.forward!.username}:${encryptionService.decryptText(this.settings!.forward.password)}`
        ).toString('base64');
        headers['Proxy-Authorization'] = `Basic ${cred}`;
      }
      const options: http.RequestOptions = {
        host: proxyUrl.hostname,
        port: Number(proxyUrl.port || 80),
        method: req.method,
        path: req.url,
        headers
      };
      const upstreamReq = http.request(options, upstreamRes => {
        if (this.refuseInvalidResponse(upstreamRes, res)) {
          return;
        }
        res.writeHead(upstreamRes.statusCode!, upstreamRes.headers);
        upstreamRes.pipe(res);
      });
      upstreamReq.on(
        'error',
        this.createFailureHandler(res, error => `Upstream proxy error: ${error.message}`)
      );
      req.pipe(upstreamReq);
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
      const proxyUrl = new URL(this.settings!.forward.url!);
      this._logger.trace(`Forward ${req.method} request to ${req.url} via upstream proxy ${this.settings!.forward.url!}`);

      const upstreamSocket = net.createConnection({ host: proxyUrl.hostname, port: Number(proxyUrl.port || 80) }, () => {
        let authHeader = '';
        if (this.settings?.forward?.username) {
          const cred = Buffer.from(
            `${this.settings!.forward!.username}:${encryptionService.decryptText(this.settings!.forward.password)}`
          ).toString('base64');
          authHeader = `Proxy-Authorization: Basic ${cred}\r\n`;
        }
        upstreamSocket.write(`CONNECT ${req.url} HTTP/1.1\r\nHost: ${req.url}\r\n${authHeader}\r\n`);
      });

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
        this._logger.error(`Upstream proxy socket error: ${error.message}`);
        clientSocket.write(`HTTP/${req.httpVersion} 502 Bad Gateway\r\n\r\n`);
        clientSocket.end();
      });
      return upstreamSocket;
    } catch (error: unknown) {
      this._logger.error(`Proxy server error: ${(error as Error).message}`);
      return null;
    }
  }

  /**
   * Checks the credentials of a request, unless its address had too many failures: retryAfter is then the number of seconds
   * to wait before trying again. The requests without credentials do not count as failures, as clients often start with one.
   */
  private async authenticateClient(req: http.IncomingMessage): Promise<{ authenticated: boolean; retryAfter: number }> {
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

    const allowed = testIPOnFilter(this.ipFilters, clientIpAddress);
    if (!allowed) {
      this._logger.trace(`Ignore ${req.method} request to ${req.url} from IP ${clientIpAddress}`);
      return false;
    }

    return true;
  }
}

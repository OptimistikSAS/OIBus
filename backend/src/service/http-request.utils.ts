import crypto from 'node:crypto';
import https from 'node:https';
import { stringify } from 'node:querystring';

import { Agent, getGlobalDispatcher, ProxyAgent, request, setGlobalDispatcher } from 'undici';

import { version } from '../../package.json';
import { OIBusError } from '../model/engine.model';
import { BoundedCache } from './bounded-cache';
import { encryptionService } from './encryption.service';
import { getErrorMessage } from './utils';
import { getRevocationSourceId, type TlsTrust } from './utils-tls';

// Bounded well above any realistic number of distinct proxy configs in use at once, so eviction
// only ever kicks in for genuinely stale entries left behind by connector reconfiguration.
const MAX_CACHED_PROXY_AGENTS = 50;
const proxyAgentCache = new BoundedCache<string, ProxyAgent>(MAX_CACHED_PROXY_AGENTS, agent => void agent.destroy?.());
const tlsTrustAgentCache = new BoundedCache<string, Agent>(MAX_CACHED_PROXY_AGENTS, agent => void agent.destroy?.());

export function clearProxyAgentCache(): void {
  proxyAgentCache.clear();
  tlsTrustAgentCache.clear();
}

/**
 * Replaces the default agents of undici (the requests without TLS options: the standard validation) and of `node:https` (the
 * forward proxy), closing the connections they keep open and dropping their TLS sessions, after a change of the certification
 * authorities the standard validation trusts: the next requests validate the certificate of their server with the new ones
 */
export function resetDefaultAgents(): void {
  const dispatcher = getGlobalDispatcher();
  setGlobalDispatcher(new Agent());
  dispatcher.destroy().catch(() => undefined);
  const agent = https.globalAgent;
  https.globalAgent = new https.Agent(agent.options);
  agent.destroy();
}

export type ReqURL = Parameters<typeof request>['0'];
/**
 * Extended request type.
 * For original type check {@link request}'s options parameter
 */
export type ReqOptions = Parameters<typeof request>['1'] & {
  /** Timeout in ms */
  timeout?: number;
  /**
   * Request authorization options.
   * Token based options will be provided with the 'Authorization' header.
   * Note: These options override the 'Authorization' header if provided.
   */
  auth?: ReqAuthOptions;
  proxy?: ReqProxyOptions;
  /**
   * How the certificate of the server is validated (see `toTlsTrust`): with the standard validation of Node.js when
   * omitted or empty
   */
  tls?: TlsTrust;
};

export interface ReqProxyOptions {
  url: string;
  /**
   * Proxy authorization options.
   * Token based options will be provided with the 'Proxy-Authorization' header.
   */
  auth?: ReqAuthOptions;
  /**
   * How the certificate of an `https://` proxy is validated (see `toProxyTlsTrust`): with the standard validation of Node.js
   * when omitted
   */
  tls?: TlsTrust;
}

export type ReqAuthOptions =
  | {
      /** Basic [base64 encoded username:password] */
      type: 'basic';
      username: string;
      /** Encrypted password */
      password?: string | null;
    }
  | {
      /** Bearer [token] */
      type: 'bearer';
      /** Encrypted token */
      token: string;
    }
  | {
      /** [username:password]@url */
      type: 'url';
      username: string;
      /** Encrypted password */
      password?: string | null;
    };

/**
 * Extended request response type.
 * For original type check {@link Dispatcher.ResponseData}
 */
export type ReqResponse = Awaited<ReturnType<typeof request>> & {
  ok: boolean;
};

/**
 * Get the URL of an endpoint of the configured host. An endpoint written as a full URL replaces the host: it is only accepted
 * when it leads to the allowed origin (the configured host by default), because the request carries the credentials of this host.
 * @throws OIBusError with forceRetry, so that a north keeps its content until the endpoint is fixed
 */
export function getEndpointUrl(endpoint: string, host: string, allowedOrigin = new URL(host).origin): URL {
  const url = new URL(endpoint, host);
  if (url.origin !== allowedOrigin) {
    throw new OIBusError(
      `The endpoint leads to "${url.origin}" instead of the configured host "${allowedOrigin}": the request has not been sent`,
      true
    );
  }
  return url;
}

export async function HTTPRequest(url: ReqURL, options: ReqOptions = {}): Promise<ReqResponse> {
  if (!options.headers) {
    options.headers = {};
  }

  if (!('User-Agent' in options.headers)) {
    options.headers = { ...options.headers, 'User-Agent': `OIBus/${version} (https://oibus.optimistik.com/)` };
  }
  // Remove potential user provided non-capitalized user-agent header to not have the header twice
  if ('user-agent' in options.headers!) {
    delete options.headers['user-agent'];
  }

  // undici refuses the query option when the URL already has a query string: both are sent, the one of the URL first
  if (options.query) {
    const urlWithQuery = new URL(url.toString());
    if (urlWithQuery.search) {
      const query = stringify(options.query);
      if (query) {
        urlWithQuery.search += `&${query}`;
      }
      url = urlWithQuery;
      delete options.query;
    }
  }

  if (options.auth) {
    const { token, url: authUrl } = getAuthorization(options.auth, url.toString());
    url = authUrl;

    if (token) {
      // Remove potential user provided non-capitalized authorization header to not have the header twice
      if ('authorization' in options.headers!) {
        delete options.headers.authorization;
      }

      options.headers = { ...options.headers, Authorization: token };
    }

    delete options.auth; // remove non-standard option
  }

  const tlsTrust = options.tls && Object.keys(options.tls).length > 0 ? options.tls : null;
  delete options.tls; // remove non-standard option
  if (options.proxy) {
    options.dispatcher = createProxy(options.proxy, tlsTrust);
    delete options.proxy; // remove non-standard option
  } else if (tlsTrust) {
    options.dispatcher = tlsTrustAgent(tlsTrust);
  }

  if (options.timeout) {
    options.signal = AbortSignal.timeout(options.timeout);
    delete options.timeout; // remove non-standard option
  }

  const response = (await request(url, options)) as ReqResponse;
  // As per https://github.com/nodejs/undici/blob/main/lib/web/fetch/response.js#L199
  response.ok = response.statusCode >= 200 && response.statusCode <= 299;

  return response;
}

// Enough for the message of an API, while an error page or an endless answer does not fill the memory and the logs
const MAX_ERROR_BODY_SIZE = 4096;

/**
 * Read the beginning of the body of a failed request, to be written in an error message. The connection is closed when the body
 * is longer. It never throws, so that the status of the response is always reported, even if its body cannot be read.
 */
export async function readErrorBody(response: ReqResponse): Promise<string> {
  // With the stream option, a character cut by the limit is left out
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for await (const chunk of response.body) {
      const bytes = (chunk as Buffer).subarray(0, MAX_ERROR_BODY_SIZE - size);
      text += decoder.decode(bytes, { stream: true });
      size += bytes.length;
      if (bytes.length < (chunk as Buffer).length) {
        // Leaving the loop destroys the body, which closes the connection
        return `${text}... (truncated)`;
      }
    }
    return text + decoder.decode();
  } catch (error: unknown) {
    return `${text}... (the rest of the response could not be read: ${getErrorMessage(error)})`;
  }
}

/**
 * HTTP Status codes which can be retried
 */
export const retryableHttpStatusCodes = [
  // Only retry the request if the status code is one of the following
  // Source: https://developer.mozilla.org/en-US/docs/Web/HTTP/Status
  401, // Unauthorized
  403, // Forbidden
  404, // Not Found
  407, // Proxy Authentication Required
  408, // Request Timeout
  429, // Too Many Requests
  500, // Server error
  502, // Bad Gateway
  503, // Service Unavailable
  504, // Gateway Timeout
  511 //  Network Authentication Required
];

/**
 * Helper function to get correct authorization data.
 *
 * URL is always returned, and is left unchanged when the auth type is not 'url'
 */
function getAuthorization(options: ReqAuthOptions, url: string) {
  const auth: { token?: string; url: string } = { url };

  switch (options.type) {
    case 'basic': {
      const username = options.username;
      const password = encryptionService.decryptText(options.password);

      auth.token = 'Basic ' + Buffer.from(`${username}:${password}`).toString('base64');
      break;
    }
    case 'bearer': {
      let token = encryptionService.decryptText(options.token);

      // Make sure to include "Bearer " in front of the token, if the token provided does not have it
      if (!token.startsWith('Bearer ')) {
        token = `Bearer ${token}`;
      }

      auth.token = token;
      break;
    }

    case 'url': {
      const urlObj = new URL(url);
      urlObj.username = options.username;
      urlObj.password = encryptionService.decryptText(options.password);
      auth.url = urlObj.toString();
      break;
    }
  }

  return auth;
}

/**
 * The key of the agents validating the certificate of the server with these TLS options: the trusted certificates, a
 * certificate of a server being checked by its fingerprint, and the revocation list refusing the certificates revoked in the
 * store (see `toTlsTrust`): an agent keeps the options of its first request
 */
function tlsTrustKey(trust: TlsTrust): string {
  const certificates = crypto
    .createHash('sha256')
    .update((trust.ca ?? []).join(''))
    .digest('hex');
  return `${certificates}|${trust.allowPartialTrustChain ?? false}|${trust.checkServerIdentity ? 'pinned' : 'ca'}|${getRevocationSourceId(trust)}`;
}

function tlsTrustAgent(trust: TlsTrust): Agent {
  const cacheKey = tlsTrustKey(trust);
  const cached = tlsTrustAgentCache.get(cacheKey);
  if (cached) return cached;
  const agent = new Agent({ connect: { ...trust } });
  tlsTrustAgentCache.set(cacheKey, agent);
  return agent;
}

function createProxy(options: NonNullable<ReqOptions['proxy']>, tlsTrust: TlsTrust | null): ProxyAgent {
  const proxyOptions: ProxyAgent.Options = { uri: options.url };

  if (tlsTrust) {
    proxyOptions.requestTls = { ...tlsTrust };
  }
  if (options.tls) {
    proxyOptions.proxyTls = { ...options.tls };
  }

  if (options.auth) {
    const { token, url } = getAuthorization(options.auth, options.url);
    proxyOptions.token = token;
    proxyOptions.uri = url;
  }

  const cacheKey =
    `${proxyOptions.uri}|${proxyOptions.token ?? ''}|${tlsTrust ? tlsTrustKey(tlsTrust) : ''}|` +
    `${options.tls ? tlsTrustKey(options.tls) : ''}`;
  const cached = proxyAgentCache.get(cacheKey);
  if (cached) return cached;

  const agent = new ProxyAgent(proxyOptions);
  proxyAgentCache.set(cacheKey, agent);
  return agent;
}

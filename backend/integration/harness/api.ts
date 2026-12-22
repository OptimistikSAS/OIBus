/** A connector which cannot be stopped fails its test, instead of blocking it */
const REQUEST_TIMEOUT = 15_000;

/** Calls the API of an OIBus, with the same credentials for every request */
export default class Api {
  private readonly url: string;
  private readonly authorization: string;

  constructor(url: string, authorization: string) {
    this.url = url;
    this.authorization = authorization;
  }

  /**
   * @param body sent as JSON, or as it is when it is a form
   * @returns the JSON answered, `undefined` without content
   */
  async request<T = void>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', route: string, body?: unknown): Promise<T> {
    const text = await this.requestText(method, route, body);
    return (text ? JSON.parse(text) : undefined) as T;
  }

  /** Same as `request`, for the routes which do not answer JSON */
  async requestText(method: 'GET' | 'POST' | 'PUT' | 'DELETE', route: string, body?: unknown): Promise<string> {
    const json = body !== undefined && !(body instanceof FormData);
    const response = await fetch(`${this.url}${route}`, {
      method,
      headers: { authorization: this.authorization, ...(json && { 'content-type': 'application/json' }) },
      body: json ? JSON.stringify(body) : (body as FormData | undefined),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT)
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`${method} ${route} answered ${response.status}: ${text}`);
    }
    return text;
  }
}

export const basicAuthorization = (username: string, password: string): string =>
  `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;

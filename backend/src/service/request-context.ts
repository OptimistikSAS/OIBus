import { AsyncLocalStorage } from 'node:async_hooks';

/** What the code run for an authenticated request of the API knows about it, without receiving the request. */
export interface RequestContext {
  /** The user authenticated */
  userId: string;
  /** The name of the API token the request is authenticated with, null for a password or a session of the web UI */
  apiTokenName: string | null;
}

const storage = new AsyncLocalStorage<RequestContext>();

/** Runs `callback` (the rest of the handling of a request) in the context of the request */
export const runInRequestContext = <T>(context: RequestContext, callback: () => T): T => storage.run(context, callback);

/**
 * The name of the API token the current request is authenticated with, when the change `userId` records is made by the
 * user of that request: a timer or a task started by a request runs in its context too, but what it changes later is
 * not attributed to its user.
 */
export const currentApiTokenName = (userId: string): string | null => {
  const context = storage.getStore();
  return context?.userId === userId ? context.apiTokenName : null;
};

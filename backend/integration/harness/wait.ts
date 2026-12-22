import { setTimeout as sleep } from 'node:timers/promises';

const POLLING_INTERVAL = 100;

/**
 * Polls until `read` returns something else than `null` or `undefined`. What `read` throws is not fatal before the
 * timeout (a server not started yet, a file half written): the last error is part of the one thrown at the timeout.
 * @param describe what is waited for, and what there is instead: called once, at the timeout
 */
export const waitFor = async <T>(
  read: () => Promise<T | null | undefined> | T | null | undefined,
  describe: () => string,
  timeout = 20_000
): Promise<T> => {
  const deadline = Date.now() + timeout;
  let lastError: unknown;
  do {
    try {
      const value = await read();
      if (value !== null && value !== undefined) {
        return value;
      }
      lastError = undefined;
    } catch (error: unknown) {
      lastError = error;
    }
    await sleep(POLLING_INTERVAL);
  } while (Date.now() < deadline);
  const reason = lastError ? `\nLast error: ${lastError instanceof Error ? lastError.message : String(lastError)}` : '';
  throw new Error(`Not received after ${timeout / 1000} s: ${describe()}${reason}`);
};

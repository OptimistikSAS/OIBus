import type { Socket } from 'node:net';

import type sftpClient from 'ssh2-sftp-client';

// An operation fails after this time without any progress. It is not a limit on the duration of a transfer, but the listing
// of a folder gives no sign of progress: it must be long enough for a large folder on a slow server.
export const SFTP_INACTIVITY_TIMEOUT = 300_000;
const SFTP_INACTIVITY_CHECK_INTERVAL = 10_000;
// Closing a connection only takes a round trip
export const SFTP_END_TIMEOUT = 10_000;

export class SftpTimeoutError extends Error {}

/**
 * Close the socket right away: without an answer from the server, `client.end()` waits forever. Neither ssh2-sftp-client nor
 * ssh2 gives a way to do it once the connection is ending.
 */
const destroySocket = (client: sftpClient): void => {
  (client as unknown as { client?: { _sock?: Socket } }).client?._sock?.destroy();
};

/**
 * Wait for an SFTP operation, which has no timeout of its own. When the value returned by `getProgress` (a number of bytes)
 * stays the same for SFTP_INACTIVITY_TIMEOUT, the connection is closed, since a server that stopped answering cannot be used
 * anymore, and the returned promise is rejected with an SftpTimeoutError.
 */
export const withSftpTimeout = async <T>(
  client: sftpClient,
  description: string,
  operation: Promise<T>,
  getProgress: () => number = () => 0
): Promise<T> => {
  let interval: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    let progress = getProgress();
    let inactivity = 0;
    interval = setInterval(() => {
      const newProgress = getProgress();
      inactivity = newProgress === progress ? inactivity + SFTP_INACTIVITY_CHECK_INTERVAL : 0;
      progress = newProgress;
      if (inactivity >= SFTP_INACTIVITY_TIMEOUT) {
        clearInterval(interval);
        reject(new SftpTimeoutError(`No response from the SFTP server for ${SFTP_INACTIVITY_TIMEOUT / 1000} s (${description})`));
        destroySocket(client);
      }
    }, SFTP_INACTIVITY_CHECK_INTERVAL);
  });
  try {
    return await Promise.race([operation, timeout]);
  } finally {
    clearInterval(interval);
  }
};

/**
 * End the connection, and close it without the server when it does not answer in SFTP_END_TIMEOUT.
 */
export const endSftpClient = async (client: sftpClient): Promise<void> => {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new SftpTimeoutError(`No response from the SFTP server for ${SFTP_END_TIMEOUT / 1000} s (end of the connection)`));
      destroySocket(client);
    }, SFTP_END_TIMEOUT);
  });
  try {
    await Promise.race([client.end(), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

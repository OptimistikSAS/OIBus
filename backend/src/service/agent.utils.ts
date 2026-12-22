import { ReqResponse, readErrorBody } from './http-request.utils';

// Time given to the OIBus agent to answer, on top of the timeouts it applies itself
export const AGENT_MARGIN = 30_000;
// Time given to the agent to connect to a source without a connection timeout setting. DCOM can take more than one minute.
export const AGENT_CONNECTION_TIMEOUT = 120_000;
// Time given to the agent to run a query and read its rows, unless the timeouts of the connector are longer
export const AGENT_MIN_READ_TIMEOUT = 300_000;

/**
 * Check the answer of the agent to a connect command: it accepts the command with the status 200, including when it is already
 * connected, and gives the reason of a failure in the body of the other answers.
 */
export async function checkAgentConnection(response: ReqResponse): Promise<void> {
  if (response.statusCode !== 200) {
    throw new Error(
      `Error occurred when sending connect command to remote agent with status ${response.statusCode}: ${await readErrorBody(response)}`
    );
  }
  // Drain the response body so undici can return the connection to its pool.
  await response.body.dump();
}

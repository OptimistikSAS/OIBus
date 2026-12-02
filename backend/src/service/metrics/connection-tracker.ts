import { DateTime } from 'luxon';

/**
 * Follows the connections of a connector for the metrics history: the time it was connected and the connections lost
 * (a disconnection while the connector stops is expected, not a lost connection).
 */
export default class ConnectionTracker {
  private connectedSince: number | null = null;
  private disconnections = 0;
  private connectedDuration = 0;

  connected(): void {
    // A connector may confirm its connection again (a reconnection without a disconnection)
    this.connectedSince ??= DateTime.now().toMillis();
  }

  disconnected(expected: boolean): void {
    // Also called when a connection attempt fails: it is not a lost connection
    if (this.connectedSince === null) return;
    this.connectedDuration += DateTime.now().toMillis() - this.connectedSince;
    this.connectedSince = null;
    if (!expected) {
      this.disconnections += 1;
    }
  }

  /** Returns what happened since the previous call, and starts counting again */
  take(): { disconnections: number; connectedDuration: number } {
    const now = DateTime.now().toMillis();
    let connectedDuration = this.connectedDuration;
    if (this.connectedSince !== null) {
      connectedDuration += now - this.connectedSince;
      this.connectedSince = now;
    }
    const taken = { disconnections: this.disconnections, connectedDuration };
    this.disconnections = 0;
    this.connectedDuration = 0;
    return taken;
  }
}

import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type { SouthConnectorExploreEntry } from '../../shared/model/domain/south-connector.model';

import type SouthConnector from '../south/south-connector';
import { generateRandomId } from './utils';

// A stateful explore session keeps a connected South connector in memory so the user can
// interactively browse the data source (expand OPC-UA nodes, walk a folder tree, ...).
const DEFAULT_IDLE_TIMEOUT = 600_000; // 10 minutes of inactivity before a session is closed
const DEFAULT_MAX_SESSIONS = 20; // upper bound on concurrent live sessions

interface ExploreSession {
  id: string;
  south: SouthConnector<SouthSettings, SouthItemSettings>;
  // False for the engine's live instance of a running connector: the session borrows it, so closing
  // the session must not stop the connector.
  stopOnClose: boolean;
  timer: NodeJS.Timeout;
}

/**
 * Holds interactive "explore" sessions in memory. Each session wraps a connected, ephemeral
 * South connector; the caller is responsible for building and connecting it before `start`.
 * Sessions are keyed by a generated id (never the connector id, which is shared by all
 * unsaved connectors) and are automatically closed after a period of inactivity.
 */
export default class SouthExploreSessionManager {
  private readonly sessions = new Map<string, ExploreSession>();

  private readonly idleTimeout: number;
  private readonly maxSessions: number;

  constructor(idleTimeout: number = DEFAULT_IDLE_TIMEOUT, maxSessions: number = DEFAULT_MAX_SESSIONS) {
    this.idleTimeout = idleTimeout;
    this.maxSessions = maxSessions;
  }

  /**
   * Register an already-connected South connector as a new explore session, stopped when the session
   * closes unless `stopOnClose` is false. Evicts the oldest session first when the maximum number of
   * sessions is reached.
   */
  async start(south: SouthConnector<SouthSettings, SouthItemSettings>, stopOnClose = true): Promise<string> {
    if (this.sessions.size >= this.maxSessions) {
      // Evict the least-recently-used session. The map preserves insertion order and `browse`
      // re-inserts on access, so the first key is the one untouched the longest.
      const lruId = this.sessions.keys().next().value;
      if (lruId) {
        await this.close(lruId);
      }
    }
    const id = generateRandomId();
    this.sessions.set(id, { id, south, stopOnClose, timer: this.armTimer(id) });
    return id;
  }

  /**
   * Browse (expand) an entry within a session. Resets the session's idle timer and marks it as
   * most-recently-used for LRU eviction.
   */
  async browse(sessionId: string, parentId: string | null): Promise<Array<SouthConnectorExploreEntry>> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      throw new Error(`Explore session "${sessionId}" not found`);
    }
    if (!session.south.hasExplore()) {
      throw new Error('South connector does not support exploration');
    }
    // Move to the end of the map so it becomes the most-recently-used session.
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, session);
    this.resetTimer(session);
    return await session.south.explore(parentId);
  }

  /**
   * Close a session and release its connector (unless the session only borrowed it). Idempotent.
   */
  async close(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (!session) {
      return;
    }
    clearTimeout(session.timer);
    this.sessions.delete(sessionId);
    if (session.stopOnClose) {
      await session.south.stop();
    }
  }

  /**
   * Close every open session. Used on OIBus shutdown to avoid leaking live sessions.
   */
  async closeAll(): Promise<void> {
    await Promise.all([...this.sessions.keys()].map(id => this.close(id)));
  }

  private armTimer(sessionId: string): NodeJS.Timeout {
    const timer = setTimeout(() => {
      this.close(sessionId).catch(() => undefined);
    }, this.idleTimeout);
    timer.unref?.();
    return timer;
  }

  private resetTimer(session: ExploreSession): void {
    clearTimeout(session.timer);
    session.timer = this.armTimer(session.id);
  }
}

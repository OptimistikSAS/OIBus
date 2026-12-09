import type { SouthConnectorExploreEntry, SouthExploreErrorKind } from '../domain/south-connector.model';

/**
 * Result of starting an explore session.
 */
export interface SouthExploreStartResult {
  /**
   * Identifier of the stateful explore session, used for subsequent browse/close calls.
   */
  sessionId: string;

  /**
   * The root-level entries of the data source.
   */
  entries: Array<SouthConnectorExploreEntry>;
}

/**
 * Body of the error response of the explore endpoints (start and browse).
 */
export interface SouthExploreErrorResponse {
  /**
   * The error raised by the data source.
   */
  message: string;

  /**
   * Why the data source could not be explored, null when it can't be told.
   */
  kind: SouthExploreErrorKind | null;
}

/**
 * Result of browsing (expanding) an entry within an explore session.
 */
export interface SouthExploreBrowseResult {
  /**
   * The children of the browsed entry.
   */
  entries: Array<SouthConnectorExploreEntry>;
}

/**
 * Command body to browse (expand) an entry within an explore session.
 */
export interface SouthExploreBrowseCommand {
  /**
   * The id of the entry to expand, or null to (re)load the root level.
   */
  parentId: string | null;
}

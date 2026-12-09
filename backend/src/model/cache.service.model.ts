import type { CacheMetadata } from '../../shared/model/domain/engine.model';

import type { CacheSize } from './engine.model';

/** Events published by a cache service's `cacheSizeEventEmitter`. */
export interface CacheSizeEvents {
  /** Current on-disk sizes of the cache/error/archive folders (a gauge). */
  'cache-size': CacheSize;
  /** Size delta of a single file just added to the cache (a counter increment). */
  'cache-content-size': number;
}

/** Content to send: one cache entry, or several sent together as one JSON array (see `CacheService.getCacheContentToSend`) */
export interface CacheContentToSend {
  /** The cache entries, oldest first */
  filenames: Array<string>;
  /** Of the content sent: for several entries, the sums of their elements and the size of the array sent */
  metadata: CacheMetadata;
  /**
   * For several entries, where the elements of the JSON array of each are in its content file, from the first to the last
   * byte (inclusive, `end < start` when empty): found when they were checked, content files are never rewritten
   */
  arrays?: Array<{ start: number; end: number }>;
}

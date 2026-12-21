import { Readable } from 'node:stream';

import type { CacheSizeEvents } from '../../../../model/cache.service.model';
import type CacheService from '../../../../service/cache/cache.service';
import type { CacheContentDetails } from '../../../../service/cache/cache.service';
import type { CacheEntry } from '../../../../service/cache/cache-metadata-store';
import TypedEventEmitter from '../../../../service/typed-event-emitter';
import { createMock, type Mocked } from '../../../utils/test-utils';

/** The entry of a content written to the cache, as `CacheService.writeCacheContent` returns it */
export const cacheEntry = (details: CacheContentDetails, id = 'entry'): CacheEntry => ({
  id,
  state: 'cache',
  contentFile: details.contentFilename ?? `${id}.json`,
  contentSize: 0,
  contentType: details.contentType,
  numberOfElement: details.numberOfElement ?? 0,
  createdAt: 0,
  stateChangedAt: 0,
  dataSourceId: details.dataSource?.id ?? null,
  dataSourceName: details.dataSource?.name ?? null,
  errorReason: null,
  attempts: 0,
  lastAttemptAt: null,
  transformerId: details.transformerId ?? null,
  stage: 'output',
  source: null
});

/**
 * A CacheService mock describing an empty cache, which is what most north connector specs need
 */
export function createCacheServiceMock(): Mocked<CacheService> {
  return createMock<CacheService>({
    getCacheContentToSend: async () => null,
    createContentStream: () => Readable.from([]),
    isStillCached: () => true,
    recordSendFailure: async () => 1,
    getNumberOfElementsInQueue: () => 0,
    getNumberOfRawFilesInQueue: () => 0,
    cacheIsEmpty: () => true,
    cacheIsFull: () => false,
    writeCacheContent: async (_output, details) => cacheEntry(details),
    commitCacheContents: async () => true,
    updateCacheContent: async () => [],
    readTransformationInput: async () => null,
    getCacheContentSizes: () => ({ cache: 0, error: 0, archive: 0 }),
    searchCacheContent: async () => ({ searchDate: '', error: [], archive: [], cache: [], totals: { cache: 0, error: 0, archive: 0 } }),
    cacheFolder: 'cache',
    cacheSizeEventEmitter: new TypedEventEmitter<CacheSizeEvents>()
  });
}

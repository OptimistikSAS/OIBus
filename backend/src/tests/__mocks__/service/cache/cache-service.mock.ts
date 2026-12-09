import { Readable } from 'node:stream';

import type { CacheSizeEvents } from '../../../../model/cache.service.model';
import type CacheService from '../../../../service/cache/cache.service';
import TypedEventEmitter from '../../../../service/typed-event-emitter';
import { createMock, type Mocked } from '../../../utils/test-utils';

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
    getCacheContentSizes: () => ({ cache: 0, error: 0, archive: 0 }),
    searchCacheContent: async () => ({ searchDate: '', error: [], archive: [], cache: [], totals: { cache: 0, error: 0, archive: 0 } }),
    cacheFolder: 'cache',
    cacheSizeEventEmitter: new TypedEventEmitter<CacheSizeEvents>()
  });
}

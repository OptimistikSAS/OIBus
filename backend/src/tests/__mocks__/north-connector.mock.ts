import { EventEmitter } from 'node:events';
import type { ReadStream } from 'node:fs';
import { mock } from 'node:test';

import type { OIBusContent } from '../../../shared/model/common/content.model';
import type { NorthSettings } from '../../../shared/model/connector/north-settings.model';
import type {
  CacheContentUpdateCommand,
  CacheMetadata,
  CacheSearchParam,
  CacheSearchResult,
  DataFolderType,
  FileCacheContent,
  OIBusConnectionTestResult
} from '../../../shared/model/domain/engine.model';

import type { CacheMetadataSource, CacheSize } from '../../model/engine.model';
import type { NorthConnectorEntity } from '../../model/north-connector.model';
import type { ScanMode } from '../../model/scan-mode.model';
import NorthConnector from '../../north/north-connector';
import type CacheService from '../../service/cache/cache.service';

/**
 * Create a mock object for North Connector
 */
export default class NorthConnectorMock extends NorthConnector<NorthSettings> {
  constructor(connector: NorthConnectorEntity<NorthSettings>) {
    super(connector, null! as CacheService);
  }

  override start = mock.fn(async (): Promise<void> => undefined);
  override isEnabled = mock.fn((): boolean => false);
  override connect = mock.fn(async (): Promise<void> => undefined);
  override trigger = mock.fn((_scanMode: ScanMode): void => undefined);
  override addTaskToQueue = mock.fn((): void => undefined);
  override run = mock.fn(async (): Promise<void> => undefined);
  override handleContentWrapper = mock.fn(async (): Promise<void> => undefined);
  override resetCache = mock.fn(async (): Promise<void> => undefined);
  override cacheContent = mock.fn(
    async (_data: OIBusContent, _source: CacheMetadataSource, _signal?: AbortSignal): Promise<void> => undefined
  );
  override waitForCacheSpace = mock.fn(async (_signal: AbortSignal): Promise<void> => undefined);
  override isCacheEmpty = mock.fn((): boolean => true);
  override disconnect = mock.fn(async (): Promise<void> => undefined);
  override stop = mock.fn(async (): Promise<void> => undefined);
  override refreshLogger = mock.fn((): void => undefined);
  override searchCacheContent = mock.fn(
    async (_searchParams: CacheSearchParam): Promise<Omit<CacheSearchResult, 'metrics'>> => ({}) as Omit<CacheSearchResult, 'metrics'>
  );
  override getFileFromCache = mock.fn(
    async (_folder: DataFolderType, _filename: string): Promise<FileCacheContent> => ({}) as FileCacheContent
  );
  override updateCacheContent = mock.fn(async (_updateCommand: CacheContentUpdateCommand): Promise<void> => undefined);
  override disposeCache = mock.fn((): void => undefined);
  override removeExpiredCacheContent = mock.fn(
    async (_errorRetentionDuration: number, _archiveRetentionDuration: number): Promise<void> => undefined
  );
  override testConnection = mock.fn(async (): Promise<OIBusConnectionTestResult> => ({ items: [] }));
  override getCacheSizes = mock.fn((): CacheSize => ({ cache: 10, error: 20, archive: 30 }));
  override metricsEvent = new EventEmitter();

  override supportedTypes = mock.fn((): Array<string> => []);
  override handleContent = mock.fn(async (_fileStream: ReadStream, _cacheMetadata: CacheMetadata): Promise<void> => undefined);
}

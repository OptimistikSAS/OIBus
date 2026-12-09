import fs from 'node:fs/promises';
import path from 'node:path';

import { DateTime } from 'luxon';

import type DataStreamEngine from '../../engine/data-stream-engine';
import type { ILogger } from '../../model/logger.model';
import type HistoryQueryRepository from '../../repository/config/history-query.repository';
import type NorthConnectorRepository from '../../repository/config/north-connector.repository';
import type OIAnalyticsCommandRepository from '../../repository/config/oianalytics-command.repository';
import type OIAnalyticsMessageRepository from '../../repository/config/oianalytics-message.repository';
import type SouthConnectorRepository from '../../repository/config/south-connector.repository';

const CLEAN_UP_INTERVAL = 3600 * 1000; // Every hour

const FOLDERS = {
  CACHE: 'cache',
  ERROR: 'error',
  ARCHIVE: 'archive',
  METADATA: 'metadata',
  CONTENT: 'content'
} as const;

/**
 * Clean up archive and error folders after retention duration
 */
export default class CleanupService {
  private logger: ILogger;
  private readonly dataFolder: string;
  private cleanUpInterval: NodeJS.Timeout | null = null;

  private readonly historyQueryRepository: HistoryQueryRepository;
  private readonly northConnectorRepository: NorthConnectorRepository;
  private readonly southConnectorRepository: SouthConnectorRepository;
  private readonly oianalyticsMessageRepository: OIAnalyticsMessageRepository;
  private readonly oianalyticsCommandRepository: OIAnalyticsCommandRepository;
  private readonly dataStreamEngine: DataStreamEngine;

  constructor(
    logger: ILogger,
    baseCacheFolder: string,
    historyQueryRepository: HistoryQueryRepository,
    northConnectorRepository: NorthConnectorRepository,
    southConnectorRepository: SouthConnectorRepository,
    oianalyticsMessageRepository: OIAnalyticsMessageRepository,
    oianalyticsCommandRepository: OIAnalyticsCommandRepository,
    dataStreamEngine: DataStreamEngine
  ) {
    this.historyQueryRepository = historyQueryRepository;
    this.northConnectorRepository = northConnectorRepository;
    this.southConnectorRepository = southConnectorRepository;
    this.oianalyticsMessageRepository = oianalyticsMessageRepository;
    this.oianalyticsCommandRepository = oianalyticsCommandRepository;
    this.dataStreamEngine = dataStreamEngine;
    this.logger = logger;
    this.dataFolder = path.resolve(baseCacheFolder);
  }

  setLogger(value: ILogger) {
    this.logger = value;
  }

  async start(): Promise<void> {
    await this.cleanup();
    this.stop();
    this.cleanUpInterval = setInterval(this.cleanup.bind(this), CLEAN_UP_INTERVAL);
  }

  stop(): void {
    if (this.cleanUpInterval) {
      clearInterval(this.cleanUpInterval);
      this.cleanUpInterval = null;
    }
  }

  async cleanup() {
    this.logger.debug(`Cleaning up data folder...`);

    // 1. Remove orphan folders (Folders on disk that no longer have a connector)
    await this.cleanOrphans();

    // 2. Process retention policies for archive and error folders
    await this.cleanNorthConnectors();
    await this.cleanHistoryQueries();

    // 3. Clean OIAnalytics Data
    this.cleanOIAnalyticsData();
  }

  private async cleanOrphans() {
    // Scan all 3 main folders for orphaned sub-folders
    for (const mainFolder of [FOLDERS.CACHE, FOLDERS.ERROR, FOLDERS.ARCHIVE]) {
      const rootPath = path.join(this.dataFolder, mainFolder);
      let entries: Array<string> = [];

      try {
        entries = (await fs.readdir(rootPath)).filter(f => !f.endsWith('.db') && !f.endsWith('.db-shm') && !f.endsWith('.db-wal'));
      } catch {
        continue; // Folder likely doesn't exist yet
      }

      for (const folderName of entries) {
        const fullPath = path.join(rootPath, folderName);
        const folderId = this.extractIdFromFolderName(folderName);

        if (!folderId) continue;

        let exists = false;
        if (folderName.startsWith('north-')) {
          exists = !!this.northConnectorRepository.findNorthById(folderId);
        } else if (folderName.startsWith('history-')) {
          exists = !!this.historyQueryRepository.findHistoryById(folderId);
        } else if (folderName.startsWith('south-')) {
          exists = !!this.southConnectorRepository.findSouthById(folderId);
        }

        if (!exists) {
          this.logger.debug(`Folder "${folderName}" in ${mainFolder} is orphaned. Removing it.`);
          await fs
            .rm(fullPath, { force: true, recursive: true })
            .catch(err => this.logger.error(`Could not remove orphan "${fullPath}": ${err.message}`));
        }
      }
    }
  }

  private async cleanNorthConnectors() {
    const norths = this.northConnectorRepository.findAllNorthFull();

    for (const north of norths) {
      await this.applyRetentionPolicy('north', north.id, north.caching.error.retentionDuration, north.caching.archive.retentionDuration);
    }
  }

  private async cleanHistoryQueries() {
    const histories = this.historyQueryRepository.findAllHistoriesFull();

    for (const history of histories) {
      // History queries store data in a 'north' subfolder inside their main folder
      await this.applyRetentionPolicy(
        'history',
        history.id,
        history.caching.error.retentionDuration,
        history.caching.archive.retentionDuration,
        'north'
      );
    }
  }

  /**
   * Core logic to check both Error and Archive folders for a single entity
   * and send a single update command if files need removal.
   */
  private async applyRetentionPolicy(
    type: 'north' | 'history',
    entityId: string,
    errorRetention: number,
    archiveRetention: number,
    subPath = ''
  ) {
    // Folder names follow the pattern "type-entityId"
    const folderName = `${type}-${entityId}`;

    const [errorFiles, archiveFiles] = await Promise.all([
      this.scanFolderForDeletion(path.join(this.dataFolder, FOLDERS.ERROR, folderName, subPath), errorRetention),
      this.scanFolderForDeletion(path.join(this.dataFolder, FOLDERS.ARCHIVE, folderName, subPath), archiveRetention)
    ]);

    // If we found files to delete in either folder, send ONE command
    if (errorFiles.length > 0 || archiveFiles.length > 0) {
      await this.dataStreamEngine.updateCacheContent(type, entityId, {
        error: { remove: errorFiles, move: [] },
        archive: { remove: archiveFiles, move: [] },
        cache: { remove: [], move: [] }
      });
    }
  }

  private scanFolderForDeletion(targetFolder: string, retentionDuration: number): Promise<Array<string>> {
    // Optimization: Skip disk IO entirely if retention is disabled (0)
    if (retentionDuration <= 0) {
      return Promise.resolve([]);
    }

    return this.retrieveFilesToDelete(targetFolder, retentionDuration);
  }

  private cleanOIAnalyticsData() {
    const sevenDaysAgo = DateTime.now().minus({ days: 7 }).toUTC().toISO()!;

    this.oianalyticsMessageRepository
      .list({
        types: [],
        status: ['ERRORED', 'COMPLETED'],
        start: undefined,
        end: sevenDaysAgo
      })
      .forEach(m => this.oianalyticsMessageRepository.delete(m.id));

    this.oianalyticsCommandRepository
      .list({
        types: [],
        status: ['ERRORED', 'COMPLETED', 'CANCELLED'],
        start: undefined,
        ack: undefined,
        end: sevenDaysAgo
      })
      .forEach(c => this.oianalyticsCommandRepository.delete(c.id));
  }

  private async retrieveFilesToDelete(folderPath: string, retentionDuration: number): Promise<Array<string>> {
    const metadataFolder = path.join(folderPath, FOLDERS.METADATA);
    let filenames: Array<string> = [];

    try {
      filenames = await fs.readdir(metadataFolder);
    } catch {
      return []; // Folder doesn't exist or is empty
    }
    if (filenames.length === 0) {
      return [];
    }

    // Files in error/archive are never modified after they're written
    // (compaction only touches the cache folder), so mtime is effectively the
    // creation time. Corrupt metadata files used to be auto-deleted here as a
    // side effect of JSON.parse failing; that path is already handled by
    // `cache.service.start()` at process start, so we can drop the backstop.
    const retentionMs = retentionDuration * 3600 * 1000;
    const deletionThreshold = Date.now() - retentionMs;

    const decisions = await Promise.all(
      filenames.map(async filename => {
        const metadataPath = path.join(metadataFolder, filename);
        try {
          const stat = await fs.stat(metadataPath);
          return stat.mtimeMs <= deletionThreshold ? filename : null;
        } catch (error: unknown) {
          // File vanished between readdir and stat (concurrent cleanup, manual
          // removal, etc). Nothing to do — log at trace and skip.
          this.logger.trace(`stat failed for "${metadataPath}": ${(error as Error).message}`);
          return null;
        }
      })
    );

    return decisions.filter((f): f is string => f !== null);
  }

  private extractIdFromFolderName(folderName: string): string | null {
    const parts = folderName.split('-');
    return parts.length > 1 ? parts.slice(1).join('-') : null;
  }
}

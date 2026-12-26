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
  ARCHIVE: 'archive'
} as const;

/**
 * Remove the folders of deleted connectors, the content errored or archived for longer than its retention duration, and old
 * OIAnalytics messages and commands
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
      let entries: Array<string>;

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
      await this.applyRetentionPolicy(
        'history',
        history.id,
        history.caching.error.retentionDuration,
        history.caching.archive.retentionDuration
      );
    }
  }

  /** Remove the content errored or archived for longer than its retention duration (in hours, 0: kept forever). */
  private async applyRetentionPolicy(type: 'north' | 'history', entityId: string, errorRetention: number, archiveRetention: number) {
    if (errorRetention <= 0 && archiveRetention <= 0) {
      return;
    }
    try {
      await this.dataStreamEngine.removeExpiredCacheContent(type, entityId, errorRetention, archiveRetention);
    } catch (error: unknown) {
      this.logger.error(`Could not remove the expired cache content of ${type} "${entityId}": ${(error as Error).message}`);
    }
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

    // A command OIAnalytics has not acknowledged is kept: its result would be lost and, if it is still pending there, it would be
    // retrieved and executed again
    this.oianalyticsCommandRepository
      .list({
        types: [],
        status: ['ERRORED', 'COMPLETED', 'CANCELLED', 'DELETED'],
        start: undefined,
        ack: true,
        end: sevenDaysAgo
      })
      .forEach(c => this.oianalyticsCommandRepository.delete(c.id));
  }

  private extractIdFromFolderName(folderName: string): string | null {
    const parts = folderName.split('-');
    return parts.length > 1 ? parts.slice(1).join('-') : null;
  }
}

import fs from 'node:fs/promises';
import path from 'node:path';

import { OIBusContent } from '../../shared/model/common/content.model';
import { OIBusNorthType } from '../../shared/model/connector/north-manifest.model';
import { NorthSettings } from '../../shared/model/connector/north-settings.model';
import { OIBusSouthType } from '../../shared/model/connector/south-manifest.model';
import { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';

import { CONTENT_FOLDER, METADATA_FOLDER } from '../model/engine.model';
import { HistoryQueryEntity, HistoryQueryItemEntity } from '../model/histor-query.model';
import { SouthConnectorItemEntity } from '../model/south-connector.model';
import { Instant } from '../model/types';
import { buildNorth } from '../north/north-connector-factory';
import SouthCacheRepository from '../repository/cache/south-cache.repository';
import OIAnalyticsRegistrationRepository from '../repository/config/oianalytics-registration.repository';
import CacheService from '../service/cache/cache.service';
import type CertificateService from '../service/certificate.service';
import { loggerService } from '../service/logger/logger.service';
import { createFolder } from '../service/utils';
import { buildSouth } from '../south/south-connector-factory';
import HistoryQuery from './history-query';

export const buildHistoryQuery = (
  settings: HistoryQueryEntity<SouthSettings, NorthSettings, SouthItemSettings>,
  addContent: (
    southId: string,
    data: OIBusContent,
    queryTime: Instant,
    items: Array<HistoryQueryItemEntity<SouthItemSettings>>
  ) => Promise<void>,
  baseFolderPath: string,
  southCacheRepository: SouthCacheRepository,
  certificateService: CertificateService,
  oIAnalyticsRegistrationRepository: OIAnalyticsRegistrationRepository,
  orchestrator: CacheService
): HistoryQuery => {
  const north = buildNorth(
    {
      id: settings.id,
      name: settings.name,
      description: settings.description,
      enabled: settings.status === 'RUNNING',
      type: settings.northType,
      settings: settings.northSettings,
      serverTrust: settings.northServerTrust,
      caching: settings.caching,
      transformers: settings.northTransformers.map(element => ({
        id: element.id,
        transformer: element.transformer,
        options: element.options,
        items: element.items,
        source: {
          type: 'south',
          south: {
            id: settings.id,
            name: settings.name,
            type: settings.southType,
            description: settings.description,
            enabled: settings.status === 'RUNNING',
            createdBy: settings.createdBy,
            updatedBy: settings.updatedBy,
            createdAt: settings.createdAt,
            updatedAt: settings.updatedAt
          },
          items: element.items,
          group: undefined
        }
      })),
      createdBy: settings.createdBy,
      updatedBy: settings.updatedBy,
      createdAt: settings.createdAt,
      updatedAt: settings.updatedAt
    },
    certificateService,
    oIAnalyticsRegistrationRepository,
    orchestrator
  );
  // Assigned once the south is built: its callback runs only once the history query is started
  let historyQuery: HistoryQuery | null = null;
  const south = buildSouth(
    {
      id: settings.id,
      name: settings.name,
      description: settings.description,
      enabled: settings.status === 'RUNNING',
      type: settings.southType,
      settings: settings.southSettings,
      serverTrust: settings.southServerTrust,
      items: [],
      groups: [],
      createdBy: settings.createdBy,
      updatedBy: settings.updatedBy,
      createdAt: settings.createdAt,
      updatedAt: settings.updatedAt
    },
    async (
      historyId: string,
      data: OIBusContent,
      queryTime: Instant,
      items: Array<SouthConnectorItemEntity<SouthItemSettings>>,
      queryStartTime?: Instant | null,
      queryEndTime?: Instant | null
    ) =>
      // Through the history query, which waits for cache space instead of letting the north drop the content
      await historyQuery!.cacheContent(data, {
        source: 'south',
        historyQuery: true,
        southId: settings.id,
        southName: settings.name,
        queryTime,
        queryStartTime,
        queryEndTime,
        items
      }),
    path.join(baseFolderPath, 'cache', `history-${settings.id}`, 'south'),
    southCacheRepository,
    certificateService,
    oIAnalyticsRegistrationRepository
  );

  historyQuery = new HistoryQuery(settings, north, south);
  return historyQuery;
};

export const initHistoryQueryCache = async (id: string, northType: OIBusNorthType, southType: OIBusSouthType, baseFolder: string) => {
  await createFolder(path.join(baseFolder, 'cache', `history-${id}`, 'north'));
  await createFolder(path.join(baseFolder, 'cache', `history-${id}`, 'north', METADATA_FOLDER));
  await createFolder(path.join(baseFolder, 'cache', `history-${id}`, 'north', CONTENT_FOLDER));
  await createFolder(path.join(baseFolder, 'cache', `history-${id}`, 'north', 'tmp'));
  if (northType === 'opcua') {
    await createFolder(path.join(baseFolder, 'cache', `history-${id}`, 'north', 'opcua'));
  }

  await createFolder(path.join(baseFolder, 'error', `history-${id}`, 'north'));
  await createFolder(path.join(baseFolder, 'error', `history-${id}`, 'north', METADATA_FOLDER));
  await createFolder(path.join(baseFolder, 'error', `history-${id}`, 'north', CONTENT_FOLDER));

  await createFolder(path.join(baseFolder, 'archive', `history-${id}`, 'north'));
  await createFolder(path.join(baseFolder, 'archive', `history-${id}`, 'north', METADATA_FOLDER));
  await createFolder(path.join(baseFolder, 'archive', `history-${id}`, 'north', CONTENT_FOLDER));

  await createFolder(path.join(baseFolder, 'cache', `history-${id}`, 'south'));
  // The south only writes transient files in its tmp folder, deleted once cached. Nothing runs yet for this history
  // query: what is left was written by a run interrupted by a crash, and would otherwise stay there forever
  await fs
    .rm(path.join(baseFolder, 'cache', `history-${id}`, 'south', 'tmp'), { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    // What cannot be removed now is removed at the next start
    .catch(() => undefined);
  await createFolder(path.join(baseFolder, 'cache', `history-${id}`, 'south', 'tmp'));
  if (southType === 'opcua') {
    await createFolder(path.join(baseFolder, 'cache', `history-${id}`, 'south', 'opcua'));
  }
};

export const createHistoryQueryOrchestrator = (baseFolder: string, historyId: string, name: string): CacheService => {
  const logger = loggerService.createChildLogger('history-query', historyId, name);
  return new CacheService(
    logger,
    path.join(baseFolder, 'cache', `history-${historyId}`, 'north'),
    path.join(baseFolder, 'error', `history-${historyId}`, 'north'),
    path.join(baseFolder, 'archive', `history-${historyId}`, 'north')
  );
};

export const deleteHistoryQueryCache = async (id: string, baseFolder: string) => {
  await fs.rm(path.join(baseFolder, 'cache', `history-${id}`), { recursive: true, force: true });
  await fs.rm(path.join(baseFolder, 'error', `history-${id}`), { recursive: true, force: true });
  await fs.rm(path.join(baseFolder, 'archive', `history-${id}`), { recursive: true, force: true });
};

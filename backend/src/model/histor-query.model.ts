import type { OIBusNorthType } from '../../shared/model/connector/north-manifest.model';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';
import type { OIBusSouthType } from '../../shared/model/connector/south-manifest.model';
import type { SouthItemSettings, SouthSettings } from '../../shared/model/connector/south-settings.model';
import type { HistoryQueryStatus } from '../../shared/model/domain/history-query.model';

import type { ScanMode } from './scan-mode.model';
import type { HistoryTransformerWithOptions } from './transformer.model';
import type { BaseEntity, Instant } from './types';

export interface HistoryQueryEntityLight extends BaseEntity {
  name: string;
  description: string;
  status: HistoryQueryStatus;
  startTime: Instant;
  endTime: Instant;
  southType: OIBusSouthType;
  northType: OIBusNorthType;
  itemCount: number;
  enabledItemCount: number;
}

export interface HistoryQueryEntity<S extends SouthSettings, N extends NorthSettings, I extends SouthItemSettings> extends BaseEntity {
  name: string;
  description: string;
  status: HistoryQueryStatus;
  southType: OIBusSouthType;
  southSettings: S;
  queryTimeRange: {
    startTime: Instant;
    endTime: Instant;
    maxReadInterval: number;
    readDelay: number;
  };
  northType: OIBusNorthType;
  northSettings: N;
  caching: {
    trigger: {
      scanMode: ScanMode;
      numberOfElements: number;
      numberOfFiles: number;
    };
    throttling: {
      runMinDelay: number;
      maxSize: number;
      maxNumberOfElements: number;
    };
    error: {
      retryInterval: number;
      retryCount: number;
      retentionDuration: number;
      maxSize: number;
    };
    archive: {
      enabled: boolean;
      retentionDuration: number;
      maxSize: number;
    };
  };
  items: Array<HistoryQueryItemEntity<I>>;
  northTransformers: Array<HistoryTransformerWithOptions>;
}

export interface HistoryQueryItemEntity<T extends SouthItemSettings> extends BaseEntity {
  name: string;
  description: string | null;
  enabled: boolean;
  settings: T;
}

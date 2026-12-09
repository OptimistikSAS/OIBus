import type { OIBusNorthType } from '../../shared/model/connector/north-manifest.model';
import type { NorthSettings } from '../../shared/model/connector/north-settings.model';

import type { ScanMode } from './scan-mode.model';
import type { NorthTransformerWithOptions } from './transformer.model';
import type { BaseEntity } from './types';

export interface NorthConnectorEntityLight extends BaseEntity {
  name: string;
  type: OIBusNorthType;
  description: string;
  enabled: boolean;
}

export interface NorthConnectorEntity<T extends NorthSettings> extends BaseEntity {
  name: string;
  type: OIBusNorthType;
  description: string;
  enabled: boolean;
  settings: T;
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
  transformers: Array<NorthTransformerWithOptions>;
}

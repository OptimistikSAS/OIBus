import type { OIBusObjectAttribute } from '../../shared/model/connector/form.model';
import type { InputType, OutputType } from '../../shared/model/connector/transformer-manifest.model';
import type { DataSourceType, TransformerLanguage } from '../../shared/model/domain/transformer.model';

import type { SouthConnectorEntityLight, SouthConnectorItemEntityLight, SouthItemGroupEntity } from './south-connector.model';
import type { BaseEntity } from './types';

export interface BaseTransformer {
  id: string;
  inputType: InputType;
  outputType: OutputType;
  type: 'custom' | 'standard';
}

export interface CustomTransformer extends BaseEntity, BaseTransformer {
  type: 'custom';
  name: string;
  description: string;
  customCode: string;
  language: TransformerLanguage;
  customManifest: OIBusObjectAttribute;
  timeout: number;
  /** In MiB */
  maxInputSize: number;
}

export interface StandardTransformer extends BaseTransformer {
  functionName: string;
  type: 'standard';
}

export type Transformer = CustomTransformer | StandardTransformer;

interface BaseSourceOrigin {
  type: DataSourceType;
}

export interface SourceOriginSouth extends BaseSourceOrigin {
  type: 'south';

  /**
   * The south associated to the transformer
   */
  south: SouthConnectorEntityLight;

  /**
   * The group associated to the transformer (mutually exclusive with items)
   */
  group?: SouthItemGroupEntity;

  /**
   * The list of items associated to the transformer
   */
  items: Array<SouthConnectorItemEntityLight>;

  /**
   * The items left out of a transformer applying to all the items of the south, or of the group
   */
  excludedItems?: Array<SouthConnectorItemEntityLight>;
}

export interface SourceOriginOIAnalytics extends BaseSourceOrigin {
  type: 'oianalytics-setpoint';
}

export interface SourceOriginAPI extends BaseSourceOrigin {
  type: 'oibus-api';
  /** Undefined for the transformer applying to every data source */
  dataSourceId?: string;
}

export type TransformerSource = SourceOriginSouth | SourceOriginOIAnalytics | SourceOriginAPI;

export interface NorthTransformerWithOptions {
  id: string;
  transformer: Transformer;
  source: TransformerSource;
  options: Record<string, unknown>;
}

export interface HistoryTransformerWithOptions {
  id: string;
  transformer: Transformer;
  options: Record<string, unknown>;
  items: Array<SouthConnectorItemEntityLight>;
}

import { SouthConnectorItemDTO } from '@oibus/shared/api/south-connector.model';
import { OIBusObjectAttribute, OIBusScanModeAttribute } from '@oibus/shared/connector/form.model';
import { IOT_FAMILY_SOUTH_TYPES, SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';
import {
  SouthCachingStrategy,
  SouthCachingThresholdType,
  SouthHistoryEmptyIntervalStrategy,
  SouthHistoryRecoveryStrategy
} from '@oibus/shared/domain/south-connector.model';

import { SettingsSummaryContext, SettingSummary, summarizeSettings } from '../../shared/form/oibus-settings-summary/settings-summary';
import { ItemSummary } from './item-modal-steps';

export const RECOVERY_STRATEGIES: Array<{ value: SouthHistoryRecoveryStrategy; labelKey: string }> = [
  { value: 'newest', labelKey: 'south.items.recovery-strategy-newest' },
  { value: 'oldest', labelKey: 'south.items.recovery-strategy-oldest' }
];

export const EMPTY_INTERVAL_STRATEGIES: Array<{ value: SouthHistoryEmptyIntervalStrategy; labelKey: string }> = [
  { value: 'keep', labelKey: 'south.items.empty-interval-strategy-keep' },
  { value: 'advance', labelKey: 'south.items.empty-interval-strategy-advance' }
];

export const CACHING_STRATEGIES: Array<{ value: SouthCachingStrategy; labelKey: string }> = [
  { value: 'allValues', labelKey: 'south.items.caching-strategy-all-values' },
  { value: 'onChange', labelKey: 'south.items.caching-strategy-on-change' },
  { value: 'threshold', labelKey: 'south.items.caching-strategy-threshold' }
];

export const THRESHOLD_TYPES: Array<{ value: SouthCachingThresholdType; labelKey: string }> = [
  { value: 'absolute', labelKey: 'south.items.threshold-type-absolute' },
  { value: 'percentage', labelKey: 'south.items.threshold-type-percentage' }
];

/**
 * A south item as summed up: its history and caching settings are its group's while it is in one, but the threshold and
 * range it overrides
 */
export interface SouthItemSummaryValues {
  name: string;
  /** Null when the item has no description */
  description: string | null;
  enabled: boolean;
  /** Null when the item has no group */
  groupName: string | null;
  scanModeName: string | null;
  maxReadInterval: number | null;
  readDelay: number | null;
  recoveryStrategy: SouthHistoryRecoveryStrategy | null;
  emptyIntervalStrategy: SouthHistoryEmptyIntervalStrategy | null;
  startTimeOffset: number | null;
  endTimeOffset: number | null;
  cachingStrategy: SouthCachingStrategy | null;
  thresholdType: SouthCachingThresholdType | null;
  threshold: number | null;
  rangeLow: number | null;
  rangeHigh: number | null;
  maxCachingInterval: number | null;
  settings: object;
}

export function getItemSettingsAttribute(manifest: SouthConnectorManifest): OIBusObjectAttribute {
  return manifest.items.rootAttribute.attributes.find(element => element.key === 'settings')! as OIBusObjectAttribute;
}

/**
 * The columns of the CSV file of the items of a connector, as exported by OIBus: the history columns only for a connector which reads
 * history, the caching ones only for a connector which caches the values it reads.
 */
export function getSouthItemCsvHeaders(manifest: SouthConnectorManifest): { expected: Array<string>; optional: Array<string> } {
  const expected = ['name', 'enabled', 'scanMode'];
  const optional = ['description', 'group'];
  if (manifest.modes.history) {
    optional.push('maxReadInterval', 'readDelay', 'startTimeOffset', 'endTimeOffset', 'recoveryStrategy', 'emptyIntervalStrategy');
  }
  if (IOT_FAMILY_SOUTH_TYPES.includes(manifest.id)) {
    optional.push('caching');
  }
  const settingsAttribute = getItemSettingsAttribute(manifest);
  for (const setting of settingsAttribute.attributes) {
    if (settingsAttribute.enablingConditions.some(condition => condition.targetPathFromRoot === setting.key)) {
      optional.push(`settings_${setting.key}`);
    } else {
      expected.push(`settings_${setting.key}`);
    }
  }
  return { expected, optional };
}

export function getScanModeAttribute(manifest: SouthConnectorManifest): OIBusScanModeAttribute {
  return manifest.items.rootAttribute.attributes.find(element => element.key === 'scanMode')! as OIBusScanModeAttribute;
}

/**
 * A saved item, to be summed up. The history and caching settings of an item in a group are left empty in it: the group's
 * apply, but the threshold and range it overrides.
 */
export function toSouthItemSummaryValues(item: SouthConnectorItemDTO): SouthItemSummaryValues {
  const history = item.group ? item.group.historySettings : item;
  return {
    name: item.name,
    description: item.description,
    enabled: item.enabled,
    groupName: item.group?.standardSettings.name ?? null,
    scanModeName: (item.group ? item.group.standardSettings.scanMode : item.scanMode)?.name ?? null,
    maxReadInterval: history.maxReadInterval,
    readDelay: history.readDelay,
    recoveryStrategy: history.recoveryStrategy,
    emptyIntervalStrategy: history.emptyIntervalStrategy,
    startTimeOffset: history.startTimeOffset,
    endTimeOffset: history.endTimeOffset,
    cachingStrategy: history.cachingStrategy,
    thresholdType: history.thresholdType,
    threshold: item.threshold ?? history.threshold,
    rangeLow: item.rangeLow ?? history.rangeLow,
    rangeHigh: item.rangeHigh ?? history.rangeHigh,
    maxCachingInterval: history.maxCachingInterval,
    settings: item.settings
  };
}

/**
 * Sums up a south item: its general settings (with its history and caching settings, when its connector type has them) and the
 * settings of its connector type. `context.isInvalid` is given the path of a setting in the item form (e.g. `['name']`,
 * `['settings', 'query']`).
 */
export function summarizeSouthItem(
  item: SouthItemSummaryValues,
  manifest: SouthConnectorManifest,
  context: SettingsSummaryContext
): ItemSummary {
  const translate = (key: string): string => context.translateService.instant(key);
  const text = (labelKey: string, value: string | number | null, controlKey?: string, unitKey?: string): SettingSummary => ({
    kind: 'text',
    labelKey,
    text: value === null || value === '' ? null : unitKey ? `${value} ${translate(unitKey)}` : String(value),
    invalid: controlKey ? (context.isInvalid?.([controlKey]) ?? false) : false
  });
  const optionLabel = <T>(options: Array<{ value: T; labelKey: string }>, value: T | null): string | null => {
    const option = options.find(candidate => candidate.value === value);
    return option ? translate(option.labelKey) : null;
  };

  const general: Array<SettingSummary> = [
    text('south.items.name', item.name, 'name'),
    text('south.items.description', item.description, 'description'),
    text('south.items.status', translate(item.enabled ? 'common.enabled' : 'common.disabled')),
    text('south.items.group', item.groupName ?? translate('south.items.group-none'))
  ];
  if (getScanModeAttribute(manifest).acceptableType !== 'SUBSCRIPTION') {
    general.push(text('configuration.oibus.manifest.south.items.scan-mode', item.scanModeName, 'scanModeId'));
  }
  if (manifest.modes.history) {
    const history: Array<SettingSummary> = [];
    history.push(
      text('south.items.max-read-interval', item.maxReadInterval, 'maxReadInterval', 'common.unit.s'),
      text('south.items.read-delay', item.readDelay, 'readDelay', 'common.unit.ms'),
      text('south.items.recovery-strategy', optionLabel(RECOVERY_STRATEGIES, item.recoveryStrategy)),
      text('south.items.empty-interval-strategy', optionLabel(EMPTY_INTERVAL_STRATEGIES, item.emptyIntervalStrategy)),
      text('south.items.start-time-offset', item.startTimeOffset, 'startTimeOffset', 'common.unit.ms'),
      text('south.items.end-time-offset', item.endTimeOffset, 'endTimeOffset', 'common.unit.ms')
    );
    general.push({ kind: 'group', labelKey: 'south.edit-item-modal.history-settings', settings: history });
  }
  if (IOT_FAMILY_SOUTH_TYPES.includes(manifest.id)) {
    const strategy = item.cachingStrategy;
    const caching = [text('south.items.caching-strategy', optionLabel(CACHING_STRATEGIES, strategy), 'cachingStrategy')];
    if (strategy === 'threshold') {
      caching.push(
        text('south.items.threshold-type', optionLabel(THRESHOLD_TYPES, item.thresholdType), 'thresholdType'),
        text('south.items.threshold', item.threshold, 'threshold')
      );
      if (item.thresholdType === 'percentage') {
        caching.push(text('south.items.range-low', item.rangeLow, 'rangeLow'), text('south.items.range-high', item.rangeHigh, 'rangeHigh'));
      }
    }
    if (strategy !== 'allValues') {
      caching.push(text('south.items.max-caching-interval', item.maxCachingInterval, 'maxCachingInterval', 'common.unit.ms'));
    }
    general.push({ kind: 'group', labelKey: 'south.edit-item-modal.caching', settings: caching });
  }

  const settings = summarizeSettings(getItemSettingsAttribute(manifest), item.settings, context, ['settings']);
  return { general, settings };
}

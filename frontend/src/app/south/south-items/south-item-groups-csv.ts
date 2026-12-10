/**
 * The CSV file the groups of a south connector are exported to and imported from: one row per group, with the name of
 * its scan mode and its history settings.
 */

import csv from 'papaparse';

import { ScanModeDTO } from '@oibus/shared/api/scan-mode.model';
import { SouthItemGroupCommandDTO } from '@oibus/shared/api/south-connector.model';
import { SouthHistoryEmptyIntervalStrategy, SouthHistoryRecoveryStrategy } from '@oibus/shared/domain/south-connector.model';

import { groupScanModeId, SouthItemGroup } from './south-item-groups';

/** A row of an imported file that could not be imported: the translation key of the reason, and its parameters */
export interface GroupImportError {
  /** Counted from 1, the header excluded */
  row: number;
  messageKey: string;
  messageParams?: Record<string, string>;
}

/** The columns holding a number of the history settings */
const NUMBER_COLUMNS = ['startTimeOffset', 'endTimeOffset', 'maxReadInterval', 'readDelay'] as const;

export function groupsToCsv(groups: ReadonlyArray<SouthItemGroup>, scanModes: ReadonlyArray<ScanModeDTO>): string {
  const rows = groups.map(group => ({
    name: group.standardSettings.name,
    scanMode: scanModes.find(scanMode => scanMode.id === groupScanModeId(group))?.name ?? '',
    startTimeOffset: group.historySettings.startTimeOffset,
    endTimeOffset: group.historySettings.endTimeOffset,
    maxReadInterval: group.historySettings.maxReadInterval,
    readDelay: group.historySettings.readDelay,
    recoveryStrategy: group.historySettings.recoveryStrategy,
    emptyIntervalStrategy: group.historySettings.emptyIntervalStrategy
  }));
  return csv.unparse(rows, { header: true, delimiter: ',' });
}

/**
 * The groups to create from the rows of an imported file, and the rows that can't be: a row needs a name that no group
 * has yet (case ignored) and the name of an existing scan mode.
 */
export function parseGroupsCsv(
  content: string,
  existingGroups: ReadonlyArray<SouthItemGroup>,
  scanModes: ReadonlyArray<ScanModeDTO>
): { commands: Array<SouthItemGroupCommandDTO>; errors: Array<GroupImportError> } {
  const parsed = csv.parse<Record<string, string>>(content, { header: true, skipEmptyLines: true });
  const takenNames = new Set(existingGroups.map(group => group.standardSettings.name.toLowerCase()));
  const commands: Array<SouthItemGroupCommandDTO> = [];
  const errors: Array<GroupImportError> = [];

  parsed.data.forEach((row, index) => {
    const rowNumber = index + 1;
    const name = (row['name'] || '').trim();
    const scanModeName = (row['scanMode'] || '').trim();

    if (!name) {
      errors.push({ row: rowNumber, messageKey: 'south.groups.import.errors.missing-name' });
      return;
    }
    if (takenNames.has(name.toLowerCase())) {
      errors.push({ row: rowNumber, messageKey: 'south.groups.import.errors.duplicate-name', messageParams: { name } });
      return;
    }
    const scanMode = scanModes.find(sm => sm.name.toLowerCase() === scanModeName.toLowerCase());
    if (!scanMode) {
      errors.push({
        row: rowNumber,
        messageKey: 'south.groups.import.errors.unknown-scan-mode',
        messageParams: { scanMode: scanModeName }
      });
      return;
    }

    // an empty cell takes the default value, a 0 is kept, anything else than a number fails the row
    const numbers: Partial<Record<(typeof NUMBER_COLUMNS)[number], number>> = {};
    const invalidColumn = NUMBER_COLUMNS.find(column => {
      const value = (row[column] ?? '').trim();
      if (value === '') return false;
      numbers[column] = Number(value);
      return !Number.isFinite(numbers[column]);
    });
    if (invalidColumn) {
      errors.push({
        row: rowNumber,
        messageKey: 'south.groups.import.errors.invalid-number',
        messageParams: { column: invalidColumn, value: row[invalidColumn].trim() }
      });
      return;
    }

    takenNames.add(name.toLowerCase());
    const recoveryStrategy: SouthHistoryRecoveryStrategy = (row['recoveryStrategy'] || '').trim() === 'newest' ? 'newest' : 'oldest';
    const emptyIntervalStrategy: SouthHistoryEmptyIntervalStrategy =
      (row['emptyIntervalStrategy'] || '').trim() === 'advance' ? 'advance' : 'keep';
    commands.push({
      id: null,
      standardSettings: { name, scanModeId: scanMode.id },
      historySettings: {
        startTimeOffset: numbers.startTimeOffset ?? null,
        endTimeOffset: numbers.endTimeOffset ?? null,
        maxReadInterval: numbers.maxReadInterval ?? 3600,
        readDelay: numbers.readDelay ?? 200,
        recoveryStrategy,
        emptyIntervalStrategy,
        cachingStrategy: null
      }
    });
  });

  return { commands, errors };
}

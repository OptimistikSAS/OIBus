import { describe, expect, test } from 'vitest';

import testData from '../../../test/test-data';
import { parseGroupsCsv } from './south-item-groups-csv';

const scanModes = testData.scanMode.list;
const header = 'name,scanMode,startTimeOffset,endTimeOffset,maxReadInterval,readDelay,recoveryStrategy,emptyIntervalStrategy';

describe('parseGroupsCsv', () => {
  test('should keep a 0, and take the default values of empty cells', () => {
    const content = `${header}\nLine A,${scanModes[0].name},0,,0,0,newest,advance\nLine B,${scanModes[0].name},,,,,,`;

    const { commands, errors } = parseGroupsCsv(content, [], scanModes);

    expect(errors).toEqual([]);
    expect(commands.map(command => command.historySettings)).toEqual([
      {
        startTimeOffset: 0,
        endTimeOffset: null,
        maxReadInterval: 0,
        readDelay: 0,
        recoveryStrategy: 'newest',
        emptyIntervalStrategy: 'advance',
        cachingStrategy: null
      },
      {
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: 3600,
        readDelay: 200,
        recoveryStrategy: 'oldest',
        emptyIntervalStrategy: 'keep',
        cachingStrategy: null
      }
    ]);
  });

  test('should not import a row with a value that is not a number', () => {
    const content = `${header}\nLine A,${scanModes[0].name},,,one hour,200,,\nLine B,${scanModes[0].name},,,3600,200,,`;

    const { commands, errors } = parseGroupsCsv(content, [], scanModes);

    expect(errors).toEqual([
      {
        row: 1,
        messageKey: 'south.groups.import.errors.invalid-number',
        messageParams: { column: 'maxReadInterval', value: 'one hour' }
      }
    ]);
    expect(commands.map(command => command.standardSettings.name)).toEqual(['Line B']);
  });
});

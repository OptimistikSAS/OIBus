import { describe, expect, test } from 'vitest';

import { SouthItemGroupCommandDTO } from '@oibus/shared/api/south-connector.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';

import testData from '../../../test/test-data';
import { groupsToCsv, parseGroupsCsv } from './south-item-groups-csv';

const scanModes = testData.scanMode.list;
/** Reads history, caches no values */
const historyManifest = testData.south.manifest;
/** Caches values, reads no history */
const iotManifest: SouthConnectorManifest = {
  ...testData.south.manifest,
  id: 'modbus',
  modes: { ...testData.south.manifest.modes, history: false }
};
const mqttManifest: SouthConnectorManifest = { ...iotManifest, id: 'mqtt' };
const header = 'name,scanMode,startTimeOffset,endTimeOffset,maxReadInterval,readDelay,recoveryStrategy,emptyIntervalStrategy';
/** A cell of a CSV file holding the given JSON */
const jsonCell = (json: string) => `"${json.replace(/"/g, '""')}"`;

describe('parseGroupsCsv', () => {
  test('should keep a 0, and take the default values of empty cells', () => {
    const content = `${header}\nLine A,${scanModes[0].name},0,,0,0,newest,advance\nLine B,${scanModes[0].name},,,,,,`;

    const { commands, errors } = parseGroupsCsv(content, [], scanModes, historyManifest);

    expect(errors).toEqual([]);
    expect(commands.map(command => command.historySettings)).toEqual([
      {
        startTimeOffset: 0,
        endTimeOffset: null,
        maxReadInterval: 0,
        readDelay: 0,
        recoveryStrategy: 'newest',
        emptyIntervalStrategy: 'advance',
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      },
      {
        startTimeOffset: null,
        endTimeOffset: null,
        maxReadInterval: 3600,
        readDelay: 200,
        recoveryStrategy: 'oldest',
        emptyIntervalStrategy: 'keep',
        cachingStrategy: null,
        thresholdType: null,
        threshold: null,
        rangeLow: null,
        rangeHigh: null,
        maxCachingInterval: null
      }
    ]);
  });

  test('should not import a row with a value that is not a number', () => {
    const content = `${header}\nLine A,${scanModes[0].name},,,one hour,200,,\nLine B,${scanModes[0].name},,,3600,200,,`;

    const { commands, errors } = parseGroupsCsv(content, [], scanModes, historyManifest);

    expect(errors).toEqual([
      {
        row: 1,
        messageKey: 'south.groups.import.errors.invalid-number',
        messageParams: { column: 'maxReadInterval', value: 'one hour' }
      }
    ]);
    expect(commands.map(command => command.standardSettings.name)).toEqual(['Line B']);
  });

  test('should read the caching settings of the groups, an empty cell being none', () => {
    const threshold =
      '{"strategy":"threshold","thresholdType":"percentage","threshold":5,"rangeLow":0,"rangeHigh":100,"maxCachingInterval":1000}';
    const content = `name,scanMode,caching\nA,${scanModes[0].name},${jsonCell('{"strategy":"onChange"}')}\nB,${scanModes[0].name},\nC,${scanModes[0].name},${jsonCell(threshold)}`;

    const { commands, errors } = parseGroupsCsv(content, [], scanModes, iotManifest);

    expect(errors).toEqual([]);
    expect(
      commands.map(({ historySettings: settings }) => [
        settings.cachingStrategy,
        settings.thresholdType,
        settings.threshold,
        settings.rangeLow,
        settings.rangeHigh,
        settings.maxCachingInterval
      ])
    ).toEqual([
      ['onChange', null, null, null, null, null],
      [null, null, null, null, null, null],
      ['threshold', 'percentage', 5, 0, 100, 1000]
    ]);
  });

  test('should not import a row with invalid caching settings, or a threshold caching strategy for MQTT', () => {
    const content = `name,scanMode,caching\nA,${scanModes[0].name},sometimes\nB,${scanModes[0].name},${jsonCell('{"strategy":"threshold"}')}\nC,${scanModes[0].name},${jsonCell('{"strategy":"onChange","threshold":"x"}')}`;

    const { commands, errors } = parseGroupsCsv(content, [], scanModes, mqttManifest);

    expect(commands).toEqual([]);
    expect(errors).toEqual([
      { row: 1, messageKey: 'south.groups.import.errors.invalid-caching', messageParams: { value: 'sometimes' } },
      { row: 2, messageKey: 'south.groups.import.errors.invalid-caching', messageParams: { value: '{"strategy":"threshold"}' } },
      {
        row: 3,
        messageKey: 'south.groups.import.errors.invalid-caching',
        messageParams: { value: '{"strategy":"onChange","threshold":"x"}' }
      }
    ]);
  });

  test('should ignore the columns of the settings the connector has not', () => {
    const content = `${header},caching\nA,${scanModes[0].name},10,20,60,0,newest,advance,${jsonCell('{"strategy":"onChange"}')}`;

    expect(parseGroupsCsv(content, [], scanModes, historyManifest).commands[0].historySettings.cachingStrategy).toBeNull();
    expect(parseGroupsCsv(content, [], scanModes, iotManifest).commands[0].historySettings).toEqual({
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: 'oldest',
      emptyIntervalStrategy: 'keep',
      cachingStrategy: 'onChange',
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null
    });
  });
});

describe('groupsToCsv', () => {
  const group: SouthItemGroupCommandDTO = {
    id: 'group1',
    standardSettings: { name: 'A', scanModeId: scanModes[0].id },
    historySettings: {
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: 'oldest',
      emptyIntervalStrategy: 'keep',
      cachingStrategy: 'onChange',
      thresholdType: null,
      threshold: null,
      rangeLow: null,
      rangeHigh: null,
      maxCachingInterval: null
    }
  };

  test('should export the history settings of the groups of a connector reading history', () => {
    expect(groupsToCsv([group], scanModes, historyManifest).split('\r\n')).toEqual([
      header,
      `A,${scanModes[0].name},,,3600,200,oldest,keep`
    ]);
  });

  test('should export the caching settings of the groups of a connector caching its values, as a JSON object', () => {
    const thresholdGroup: SouthItemGroupCommandDTO = {
      ...group,
      standardSettings: { ...group.standardSettings, name: 'B' },
      historySettings: {
        ...group.historySettings,
        cachingStrategy: 'threshold',
        thresholdType: 'absolute',
        threshold: 2,
        maxCachingInterval: 1000
      }
    };

    expect(groupsToCsv([group, thresholdGroup], scanModes, iotManifest).split('\r\n')).toEqual([
      'name,scanMode,caching',
      `A,${scanModes[0].name},${jsonCell('{"strategy":"onChange"}')}`,
      `B,${scanModes[0].name},${jsonCell('{"strategy":"threshold","thresholdType":"absolute","threshold":2,"maxCachingInterval":1000}')}`
    ]);
  });
});

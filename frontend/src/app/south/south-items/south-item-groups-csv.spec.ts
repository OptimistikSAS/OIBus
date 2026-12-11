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

  test('should read the caching strategy of the groups, an empty, unknown or unsupported one being none', () => {
    const content = `name,scanMode,cachingStrategy\nA,${scanModes[0].name},onChange\nB,${scanModes[0].name},\nC,${scanModes[0].name},sometimes\nD,${scanModes[0].name},threshold`;

    expect(parseGroupsCsv(content, [], scanModes, iotManifest).commands.map(command => command.historySettings.cachingStrategy)).toEqual([
      'onChange',
      null,
      null,
      'threshold'
    ]);
    expect(parseGroupsCsv(content, [], scanModes, mqttManifest).commands.map(command => command.historySettings.cachingStrategy)).toEqual([
      'onChange',
      null,
      null,
      null
    ]);
  });

  test('should ignore the columns of the settings the connector has not', () => {
    const content = `${header},cachingStrategy\nA,${scanModes[0].name},10,20,60,0,newest,advance,onChange`;

    expect(parseGroupsCsv(content, [], scanModes, historyManifest).commands[0].historySettings.cachingStrategy).toBeNull();
    expect(parseGroupsCsv(content, [], scanModes, iotManifest).commands[0].historySettings).toEqual({
      startTimeOffset: null,
      endTimeOffset: null,
      maxReadInterval: 3600,
      readDelay: 200,
      recoveryStrategy: 'oldest',
      emptyIntervalStrategy: 'keep',
      cachingStrategy: 'onChange'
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
      cachingStrategy: 'onChange'
    }
  };

  test('should export the history settings of the groups of a connector reading history', () => {
    expect(groupsToCsv([group], scanModes, historyManifest).split('\r\n')).toEqual([
      header,
      `A,${scanModes[0].name},,,3600,200,oldest,keep`
    ]);
  });

  test('should export the caching strategy of the groups of a connector caching its values', () => {
    expect(groupsToCsv([group], scanModes, iotManifest).split('\r\n')).toEqual([
      'name,scanMode,cachingStrategy',
      `A,${scanModes[0].name},onChange`
    ]);
  });
});

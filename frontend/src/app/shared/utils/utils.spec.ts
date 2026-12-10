import { TestBed } from '@angular/core/testing';

import { TranslateService } from '@ngx-translate/core';
import { describe, expect, test } from 'vitest';

import { TransformerDTO } from '@oibus/shared/api/transformer.model';
import { InputType, OutputType } from '@oibus/shared/connector/transformer-manifest.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { copyName, getAssociatedInputType, isTransformerApplicable } from './utils';

const standard = (functionName: string, inputType: InputType, outputType: OutputType): TransformerDTO => ({
  id: functionName,
  type: 'standard',
  functionName,
  inputType,
  outputType,
  manifest: testData.north.list[0].transformers[0].transformer.manifest
});

describe('utils', () => {
  describe('getAssociatedInputType', () => {
    test('should get the type of the data sent by a south', () => {
      expect(getAssociatedInputType('ads')).toBe('record-list');
      expect(getAssociatedInputType('s7')).toBe('record-list');
      expect(getAssociatedInputType('bacnet')).toBe('record-list');
      expect(getAssociatedInputType('ethernet-ip')).toBe('record-list');
      expect(getAssociatedInputType('sqlite')).toBe('record-list');
      expect(getAssociatedInputType('mysql')).toBe('record-list');
      expect(getAssociatedInputType('odbc')).toBe('record-list');
      expect(getAssociatedInputType('oledb')).toBe('record-list');
      expect(getAssociatedInputType('influxdb')).toBe('record-list');
      expect(getAssociatedInputType('folder-scanner')).toBe('file');
      // OIAnalytics values are serialized into CSV files
      expect(getAssociatedInputType('oianalytics')).toBe('record-list');
    });
  });

  describe('isTransformerApplicable', () => {
    const file = standard('file', 'file', 'file');
    const recordListToMqtt = standard('record-list-to-mqtt', 'record-list', 'mqtt');
    const fileToMqtt = standard('file-to-mqtt', 'file', 'mqtt');

    test('should offer the file transformer for files only', () => {
      expect(isTransformerApplicable(file, 'file', ['file'])).toBe(true);
      expect(isTransformerApplicable(file, 'record-list', ['file', 'record-list'])).toBe(false);
      expect(isTransformerApplicable(file, 'file', ['mqtt'])).toBe(false);
    });

    test('should offer a transformer matching the source data type and producing a type the north accepts', () => {
      expect(isTransformerApplicable(recordListToMqtt, 'record-list', ['mqtt'])).toBe(true);
      expect(isTransformerApplicable(recordListToMqtt, 'record-list', ['file'])).toBe(false);
      expect(isTransformerApplicable(fileToMqtt, 'record-list', ['mqtt'])).toBe(false);
      expect(isTransformerApplicable(fileToMqtt, 'file', ['mqtt'])).toBe(true);
    });

    test('should only check the output type when no source is selected', () => {
      expect(isTransformerApplicable(file, null, ['file'])).toBe(true);
      expect(isTransformerApplicable(fileToMqtt, null, ['mqtt'])).toBe(true);
      expect(isTransformerApplicable(fileToMqtt, null, ['file'])).toBe(false);
    });
  });

  test('should name a copy after its original, numbered when the name is taken', () => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
    const translateService = TestBed.inject(TranslateService);

    expect(copyName('South 1', ['South 1', 'North 1'], translateService)).toBe('South 1 copy');
    expect(copyName(' South 1 ', ['South 1', 'south 1 COPY ', 'South 1 copy 2'], translateService)).toBe('South 1 copy 3');
  });
});

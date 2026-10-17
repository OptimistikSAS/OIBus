import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import path from 'node:path';
import { afterEach, before, beforeEach, describe, it, mock } from 'node:test';

import type { SouthOIAnalyticsItemSettings, SouthOIAnalyticsSettings } from '../../../shared/model/connector/south-settings.model';
import type { SouthConnectorItemTestingSettings } from '../../../shared/model/domain/south-connector.model';

import type { SouthConnectorEntity, SouthConnectorItemEntity } from '../../model/south-connector.model';
import type SouthCacheRepository from '../../repository/cache/south-cache.repository';
import type CertificateRepository from '../../repository/config/certificate.repository';
import type OIAnalyticsRegistrationRepository from '../../repository/config/oianalytics-registration.repository';
import SouthCacheRepositoryMock from '../../tests/__mocks__/repository/cache/south-cache-repository.mock';
import CertificateRepositoryMock from '../../tests/__mocks__/repository/config/certificate-repository.mock';
import OIAnalyticsRegistrationRepositoryMock from '../../tests/__mocks__/repository/config/oianalytics-registration-repository.mock';
import PinoLogger from '../../tests/__mocks__/service/logger/logger.mock';
import { createMockResponse } from '../../tests/__mocks__/undici.mock';
import testData from '../../tests/utils/test-data';
import { mockModule, reloadModule } from '../../tests/utils/test-utils';
import type SouthOIAnalyticsClass from './south-oianalytics';

const nodeRequire = createRequire(import.meta.url);

const logger = new PinoLogger();
const southCacheRepository = new SouthCacheRepositoryMock() as unknown as SouthCacheRepository;
const certificateRepository = new CertificateRepositoryMock() as unknown as CertificateRepository;
const oIAnalyticsRegistrationRepository = new OIAnalyticsRegistrationRepositoryMock() as unknown as OIAnalyticsRegistrationRepository;

const httpRequestExports = {
  readErrorBody,
  HTTPRequest: mock.fn(async (_url: URL, _options?: unknown) => createMockResponse(200, {}))
};

const utilsOianalyticsExports = {
  buildHttpOptions: mock.fn(async () => ({ headers: {}, auth: {}, timeout: 30000 })),
  getHost: mock.fn(() => 'http://mock-host'),
  getUrl: mock.fn((endpoint: string, host: string) => new URL(endpoint, host)),
  parseData: mock.fn((): { formattedResult: Array<unknown>; maxInstant?: string } => ({
    formattedResult: [],
    maxInstant: '2023-01-01T00:00:00.000Z'
  })),
  testOIAnalyticsConnection: mock.fn(async () => undefined)
};

const utilsExports = {
  checkAge: mock.fn(() => true),
  compress: mock.fn(async () => undefined),
  delay: mock.fn(async () => undefined),
  generateIntervals: mock.fn(() => []),
  groupItemsByGroup: mock.fn(() => []),
  validateCronExpression: mock.fn(() => ({ expression: '' })),
  formatQueryParams: mock.fn((): Record<string, string> => ({ formatted: 'query' })),
  persistResults: mock.fn(async () => undefined),
  generateReplacementParameters: mock.fn(() => []),
  formatInstant: mock.fn((inst: unknown) => inst),
  convertDateTimeToInstant: mock.fn((inst: unknown) => inst),
  logQuery: mock.fn(),
  generateCsvContent: mock.fn(() => ''),
  generateFilenameForSerialization: mock.fn(() => 'file.csv'),
  getErrorMessage: mock.fn((error: unknown) => {
    if (error instanceof Error) return error.message;
    if (typeof error === 'string') return error;
    if (error && typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string') {
      return (error as { message: string }).message;
    }
    return String(error);
  }),
  // Mirrors the real implementation in service/utils.ts — kept in sync manually since it's a
  // handful of lines and some tests assert the exact { itemId/itemName } / { groupId/groupName } shape.
  workUnitLogCtx: mock.fn((items: Array<{ id: string; name: string; group?: { id: string; name: string } | null }>) => {
    if (items.length === 0) return {};
    if (items.length === 1) return { itemId: items[0].id, itemName: items[0].name };
    const lead = items[0];
    return lead.group ? { groupId: lead.group.id, groupName: lead.group.name } : {};
  })
};

const baseConfiguration: SouthConnectorEntity<SouthOIAnalyticsSettings, SouthOIAnalyticsItemSettings> = {
  id: 'southId',
  name: 'south',
  type: 'oianalytics',
  description: 'test connector',
  enabled: true,
  settings: {
    useOiaModule: false,
    timeout: 30,
    specificSettings: {
      host: 'http://localhost:4200/',
      acceptUnauthorized: true,
      authentication: 'basic',
      accessKey: 'user',
      secretKey: 'pass',
      useProxy: false
    }
  },
  groups: [],
  items: [
    {
      id: 'id1',
      name: 'item1',
      enabled: true,
      settings: {
        endpoint: '/api/endpoint',
        queryParams: [{ key: 'agg', value: 'RAW' }],
        serialization: {
          type: 'csv',
          filename: 'sql-@CurrentDate.csv',
          delimiter: 'COMMA',
          compression: true,
          outputTimestampFormat: 'yyyy-MM-dd',
          outputTimezone: 'Europe/Paris'
        }
      },
      scanMode: testData.scanMode.list[0],
      group: null,
      syncWithGroup: false,
      maxReadInterval: 3600,
      readDelay: 0,
      startTimeOffset: 0,
      endTimeOffset: null,
      createdBy: '',
      updatedBy: '',
      createdAt: '',
      updatedAt: ''
    } as SouthConnectorItemEntity<SouthOIAnalyticsItemSettings>
  ],
  createdBy: '',
  updatedBy: '',
  createdAt: '',
  updatedAt: ''
};

let SouthOIAnalytics: typeof SouthOIAnalyticsClass;
let addContentCallback: ReturnType<
  typeof mock.fn<(_southId: string, _data: unknown, _queryTime: string, _items: unknown) => Promise<undefined>>
>;
let south: SouthOIAnalyticsClass;

describe('SouthOIAnalytics', () => {
  before(() => {
    mockModule(nodeRequire, '../../service/http-request.utils', httpRequestExports);
    mockModule(nodeRequire, '../../service/utils-oianalytics', utilsOianalyticsExports);
    mockModule(nodeRequire, '../../service/utils', utilsExports);
    mockModule(nodeRequire, '../../service/logger/logger.service', {
      loggerService: { createChildLogger: mock.fn(() => logger) },
      default: class {}
    });

    SouthOIAnalytics = reloadModule<{ default: typeof SouthOIAnalyticsClass }>(nodeRequire, './south-oianalytics').default;
  });

  beforeEach(() => {
    addContentCallback = mock.fn(async (_southId: string, _data: unknown, _queryTime: string, _items: unknown) => undefined);

    // Reset mutable exports
    httpRequestExports.HTTPRequest = mock.fn(async (_url: URL, _options?: unknown) => createMockResponse(200, {}));
    utilsOianalyticsExports.buildHttpOptions = mock.fn(async () => ({ headers: {}, auth: {}, timeout: 30000 }));
    utilsOianalyticsExports.getHost = mock.fn(() => 'http://mock-host');
    utilsOianalyticsExports.getUrl = mock.fn((endpoint: string, host: string) => new URL(endpoint, host));
    utilsOianalyticsExports.parseData = mock.fn((): { formattedResult: Array<unknown>; maxInstant?: string } => ({
      formattedResult: [],
      maxInstant: '2023-01-01T00:00:00.000Z'
    }));
    utilsOianalyticsExports.testOIAnalyticsConnection = mock.fn(async () => undefined);
    utilsExports.formatQueryParams = mock.fn((): Record<string, string> => ({ formatted: 'query' }));
    utilsExports.persistResults = mock.fn(async () => undefined);
    utilsExports.formatInstant.mock.resetCalls();
    utilsExports.formatInstant.mock.mockImplementation((inst: unknown) => inst);

    (oIAnalyticsRegistrationRepository as unknown as OIAnalyticsRegistrationRepositoryMock).get = mock.fn(
      () => testData.oIAnalytics.registration.completed
    );

    mock.timers.enable({ apis: ['Date'], now: new Date(testData.constants.dates.FAKE_NOW) });

    south = new SouthOIAnalytics(
      baseConfiguration,
      addContentCallback,
      southCacheRepository,
      'cacheFolder',
      certificateRepository,
      oIAnalyticsRegistrationRepository
    );
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  describe('testConnection', () => {
    it('should properly call test utils function', async () => {
      const result = south.testConnection();
      await assert.doesNotReject(result);

      assert.deepStrictEqual(utilsOianalyticsExports.testOIAnalyticsConnection.mock.calls[0].arguments, [
        baseConfiguration.settings.useOiaModule,
        testData.oIAnalytics.registration.completed,
        baseConfiguration.settings.specificSettings,
        baseConfiguration.settings.timeout * 1000,
        certificateRepository,
        false
      ]);
    });
  });

  describe('queryData (Internal)', () => {
    it('should build request correctly and return JSON data', async () => {
      const mockData = [{ val: 1 }];
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL, _options?: unknown) => createMockResponse(200, mockData));
      utilsExports.formatQueryParams = mock.fn((): Record<string, string> => ({ some: 'query' }));

      const result = await south.queryData(baseConfiguration.items[0], 'start', 'end');

      assert.deepStrictEqual(utilsExports.formatQueryParams.mock.calls[0].arguments, [
        'start',
        'end',
        baseConfiguration.items[0].settings.queryParams
      ]);
      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);
      const [urlArg, optionsArg] = httpRequestExports.HTTPRequest.mock.calls[0].arguments as [URL, { query: unknown }];
      assert.strictEqual(urlArg.href, 'http://mock-host/api/endpoint');
      assert.deepStrictEqual(optionsArg.query, { some: 'query' });
      assert.deepStrictEqual(result, mockData);
    });

    it('should throw if query request fails', async () => {
      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL, _options?: unknown) => createMockResponse(400, 'Bad Request'));

      await assert.rejects(south.queryData(baseConfiguration.items[0], 'start', 'end'), {
        message: 'HTTP request failed with status code 400 and message: Bad Request'
      });
    });
  });

  describe('testItem', () => {
    it('should parse and return formatted content', async () => {
      const mockRawData = [{ raw: 'data' }];
      const mockFormatted = [{ pointId: 'p1', value: 10 }];

      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL, _options?: unknown) => {
        mock.timers.tick(25);
        return createMockResponse(200, mockRawData);
      });
      utilsOianalyticsExports.parseData = mock.fn((): { formattedResult: Array<unknown>; maxInstant?: string } => ({
        formattedResult: mockFormatted
      }));

      const testingSettings = {
        history: { startTime: 'start', endTime: 'end' }
      } as SouthConnectorItemTestingSettings;

      const result = await south.testItem(baseConfiguration.items[0], testingSettings);

      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);
      assert.strictEqual(utilsOianalyticsExports.parseData.mock.calls.length, 1);
      assert.deepStrictEqual(utilsOianalyticsExports.parseData.mock.calls[0].arguments, [mockRawData]);
      assert.deepStrictEqual(result, {
        result: { type: 'time-values', content: mockFormatted },
        connectionDuration: 0,
        queryDuration: 25
      });
    });
  });

  describe('historyQuery', () => {
    it('should process items, persist results, and return max instant', async () => {
      const item = baseConfiguration.items[0];
      const mockRaw = [{ raw: 1 }];
      const mockFormatted = [{ pointId: 'p1', timestamp: '2023-02-01T12:00:00.000Z', data: { value: 12, unit: '°C' } }];
      const maxInstant = '2023-02-01T12:00:00.000Z';
      utilsExports.formatInstant.mock.mockImplementation(() => '2023-02-01');

      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL, _options?: unknown) => createMockResponse(200, mockRaw));
      utilsOianalyticsExports.parseData = mock.fn((): { formattedResult: Array<unknown>; maxInstant?: string } => ({
        formattedResult: mockFormatted,
        maxInstant
      }));

      const resultInstant = await south.historyQuery([item], 'start', 'end');

      assert.strictEqual(httpRequestExports.HTTPRequest.mock.calls.length, 1);
      assert.deepStrictEqual(utilsOianalyticsExports.parseData.mock.calls[0].arguments, [mockRaw]);
      assert.strictEqual(utilsExports.persistResults.mock.calls.length, 1);
      const persistArgs = utilsExports.persistResults.mock.calls[0].arguments as Array<unknown>;
      assert.deepStrictEqual(persistArgs[0], [{ pointId: 'p1', timestamp: '2023-02-01', value: 12, unit: '°C' }]);
      assert.deepStrictEqual(utilsExports.formatInstant.mock.calls[0].arguments, [
        '2023-02-01T12:00:00.000Z',
        { type: 'string', format: 'yyyy-MM-dd', timezone: 'Europe/Paris', locale: 'en-En' }
      ]);
      assert.deepStrictEqual(persistArgs[1], item.settings.serialization);
      assert.strictEqual(persistArgs[2], baseConfiguration.name);
      assert.deepStrictEqual(persistArgs[3], item);
      assert.strictEqual(persistArgs[4], testData.constants.dates.FAKE_NOW);
      assert.strictEqual(persistArgs[5], path.resolve('cacheFolder', 'tmp'));
      assert.strictEqual(typeof persistArgs[6], 'function');

      assert.strictEqual(
        (logger.info as ReturnType<typeof mock.fn>).mock.calls.some((c: { arguments: Array<unknown> }) =>
          (c.arguments[1] as string).includes(`Found ${mockFormatted.length} results`)
        ),
        true
      );
      assert.deepStrictEqual(resultInstant, { trackedInstant: '2023-02-01T12:00:00.000Z', value: mockFormatted[0] });
    });

    it('should handle empty results gracefully', async () => {
      const item = baseConfiguration.items[0];

      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL, _options?: unknown) => createMockResponse(200, []));
      utilsOianalyticsExports.parseData = mock.fn(() => ({ formattedResult: [], maxInstant: 'default' }));

      await south.historyQuery([item], 'start', 'end');

      assert.strictEqual(utilsExports.persistResults.mock.calls.length, 0);
      assert.strictEqual(
        (logger.debug as ReturnType<typeof mock.fn>).mock.calls.some((c: { arguments: Array<unknown> }) =>
          (c.arguments[1] as string).includes('No result found')
        ),
        true
      );
    });

    it('should update maxInstant correctly across multiple items', async () => {
      const items = [
        { ...baseConfiguration.items[0], name: 'i1' },
        { ...baseConfiguration.items[0], name: 'i2' }
      ];

      httpRequestExports.HTTPRequest = mock.fn(async (_url: URL, _options?: unknown) => {
        return createMockResponse(200, []);
      });

      let parseCallCount = 0;
      utilsOianalyticsExports.parseData = mock.fn((): { formattedResult: Array<unknown>; maxInstant?: string } => {
        parseCallCount++;
        if (parseCallCount === 1) return { formattedResult: [], maxInstant: '2023-01-02' };
        return { formattedResult: [], maxInstant: '2023-01-01' };
      });

      const result = await south.historyQuery(items, 'start', 'end');

      assert.deepStrictEqual(result, { trackedInstant: '2023-01-02', value: null });
    });
  });
});

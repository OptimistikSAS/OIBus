import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { before, beforeEach, describe, it } from 'node:test';

import type MetricsHistoryReadService from '../../service/metrics-history-read.service';
import { createMock, createMockServices, fixTsoaModuleResolution, Mocked, reloadModule } from '../../tests/utils/test-utils';
import { CustomExpressRequest } from '../express';
import type { MetricsHistoryController as MetricsHistoryControllerShape } from './metrics-history.controller';

const nodeRequire = createRequire(import.meta.url);

let MetricsHistoryController: typeof MetricsHistoryControllerShape;

before(() => {
  fixTsoaModuleResolution(nodeRequire);
  const mod = reloadModule<{ MetricsHistoryController: typeof MetricsHistoryControllerShape }>(nodeRequire, './metrics-history.controller');
  MetricsHistoryController = mod.MetricsHistoryController;
});

const START = '2026-01-01T00:00:00.000Z';
const END = '2026-01-02T00:00:00.000Z';
const history = { start: START, end: END, bucketDuration: 300_000, periods: [] };

describe('MetricsHistoryController', () => {
  let controller: MetricsHistoryControllerShape;
  let metricsHistoryReadService: Mocked<MetricsHistoryReadService>;
  let request: CustomExpressRequest;

  beforeEach(() => {
    metricsHistoryReadService = createMock<MetricsHistoryReadService>();
    for (const method of ['getEngineMetrics', 'getLogCounts', 'getSouthMetrics', 'getNorthMetrics', 'getHistoryQueryMetrics'] as const) {
      metricsHistoryReadService[method].mock.mockImplementation(async () => history);
    }
    request = { services: createMockServices({ metricsHistoryReadService }) } as CustomExpressRequest;
    controller = new MetricsHistoryController();
  });

  it('should get the engine metrics', async () => {
    assert.deepStrictEqual(await controller.getEngineMetrics(request, START, END), history);
    assert.deepStrictEqual(metricsHistoryReadService.getEngineMetrics.mock.calls[0].arguments, [START, END]);
  });

  it('should get the log counts of the scopes asked', async () => {
    assert.deepStrictEqual(await controller.getLogCounts(request, START, END, 'south1, ,north1 '), history);
    assert.deepStrictEqual(metricsHistoryReadService.getLogCounts.mock.calls[0].arguments, [START, END, ['south1', 'north1']]);
  });

  it('should get the metrics of the connectors and history queries asked, all by default', async () => {
    await controller.getSouthMetrics(request, START, END, 'south1,south2');
    await controller.getNorthMetrics(request, undefined, undefined, undefined);
    await controller.getHistoryQueryMetrics(request, START, undefined, '');

    assert.deepStrictEqual(metricsHistoryReadService.getSouthMetrics.mock.calls[0].arguments, [START, END, ['south1', 'south2']]);
    assert.deepStrictEqual(metricsHistoryReadService.getNorthMetrics.mock.calls[0].arguments, [undefined, undefined, []]);
    assert.deepStrictEqual(metricsHistoryReadService.getHistoryQueryMetrics.mock.calls[0].arguments, [START, undefined, []]);
  });
});

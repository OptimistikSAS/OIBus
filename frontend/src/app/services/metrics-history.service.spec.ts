import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';

import { afterEach, beforeEach, describe, expect, test } from 'vitest';

import { expectHttp } from '../../test/http-testing';
import testData from '../../test/test-data';
import { MetricsHistoryService } from './metrics-history.service';

const range = { start: '2026-01-01T00:00:00.000Z', end: '2026-01-02T00:00:00.000Z' };
const query = 'start=2026-01-01T00:00:00.000Z&end=2026-01-02T00:00:00.000Z';

describe('MetricsHistoryService', () => {
  let http: HttpTestingController;
  let service: MetricsHistoryService;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideHttpClientTesting()] });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(MetricsHistoryService);
  });

  afterEach(() => http.verify());

  test('should get the engine metrics', async () => {
    const response = testData.metricsHistory.engine;
    const result = await expectHttp(
      http,
      service.getEngineMetrics(range),
      { url: `/internal/api/metrics-history/engine?${query}` },
      { response }
    );
    expect(result).toEqual(response);
  });

  test('should get the log counts, of the scopes given', async () => {
    const response = testData.metricsHistory.logCounts;
    expect(
      await expectHttp(http, service.getLogCounts(range), { url: `/internal/api/metrics-history/logs?${query}` }, { response })
    ).toEqual(response);
    await expectHttp(http, service.getLogCounts(range, ['south1', 'north1']), {
      url: `/internal/api/metrics-history/logs?${query}&scopeIds=south1,north1`
    });
  });

  test('should get the connectors and history queries metrics, of the ids given', async () => {
    await expectHttp(http, service.getSouthMetrics(range, ['south1']), { url: `/internal/api/metrics-history/south?${query}&ids=south1` });
    await expectHttp(http, service.getNorthMetrics(range), { url: `/internal/api/metrics-history/north?${query}` });
    await expectHttp(http, service.getHistoryQueryMetrics(range, ['h1', 'h2']), {
      url: `/internal/api/metrics-history/history-queries?${query}&ids=h1,h2`
    });
  });
});

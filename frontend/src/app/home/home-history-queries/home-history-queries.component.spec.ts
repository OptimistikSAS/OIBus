import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { of } from 'rxjs';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { HistoryQueryLightDTO } from '@oibus/shared/api/history-query.model';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { createMock, MockObject } from '../../../test/vitest-create-mock';
import { HistoryQueryService } from '../../services/history-query.service';
import { provideCurrentUser } from '../../shared/current-user-testing';
import { METRICS_REFRESH_INTERVAL_MS } from '../../shared/polling';
import { HomeHistoryQueriesComponent } from './home-history-queries.component';

class HomeHistoryQueriesComponentTester {
  readonly fixture = TestBed.createComponent(HomeHistoryQueriesComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByRole('link', { name: 'Running history queries' });
  readonly count = this.root.getByCss('#running-history-query-count');
  readonly historyQueries = this.root.getByCss('.home-history-query');
  readonly none = this.root.getByCss('#no-history-query-running');
}

describe('HomeHistoryQueriesComponent', () => {
  let historyQueryService: MockObject<HistoryQueryService>;
  // the first one is running, the second one pending
  const [running, pending] = testData.historyQueries.listLight;

  beforeEach(() => {
    historyQueryService = createMock(HistoryQueryService);
    historyQueryService.list.mockReturnValue(of(testData.historyQueries.listLight));

    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideI18nTesting(),
        provideCurrentUser(),
        { provide: HistoryQueryService, useValue: historyQueryService }
      ]
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  test('should only display the running history queries, linking to their page', async () => {
    const tester = new HomeHistoryQueriesComponentTester();

    await expect.element(tester.title).toHaveAttribute('href', '/history-queries');
    await expect.element(tester.count).toHaveTextContent('1');
    await expect.element(tester.historyQueries).toHaveLength(1);
    await expect.element(tester.historyQueries.nth(0)).toMatchTextContent(running.name);
    await expect.element(tester.historyQueries.nth(0)).toHaveAttribute('href', `/history-queries/${running.id}`);
    await expect.element(tester.root.getByText(pending.name)).not.toBeInTheDocument();
    await expect.element(tester.none).not.toBeInTheDocument();
  });

  test('should display the item queried among the items of the run', async () => {
    const historyQuery: HistoryQueryLightDTO = { ...running, currentItemNumber: 3, numberOfItems: 10 };
    historyQueryService.list.mockReturnValue(of([historyQuery]));
    const tester = new HomeHistoryQueriesComponentTester();

    await expect.element(tester.historyQueries.nth(0)).toMatchTextContent('3/10 items');
  });

  test('should tell when no history query is running', async () => {
    historyQueryService.list.mockReturnValue(of([pending]));
    const tester = new HomeHistoryQueriesComponentTester();

    await expect.element(tester.none).toHaveTextContent('No history query running');
    await expect.element(tester.count).not.toBeInTheDocument();
  });

  test('should refresh the history queries', async () => {
    vi.useFakeTimers();
    historyQueryService.list.mockReturnValueOnce(of([pending]));
    const tester = new HomeHistoryQueriesComponentTester();

    await vi.advanceTimersByTimeAsync(0);
    await expect.element(tester.none).toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(METRICS_REFRESH_INTERVAL_MS);

    expect(historyQueryService.list).toHaveBeenCalledTimes(2);
    await expect.element(tester.historyQueries).toHaveLength(1);
    tester.fixture.destroy();
  });
});

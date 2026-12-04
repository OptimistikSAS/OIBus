import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { ROUTES } from '../../app.routes';
import { MonitoringPageComponent } from './monitoring-page.component';

@Component({ template: '<p id="tab-content">tab</p>' })
class TabComponent {}

describe('MonitoringPageComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideI18nTesting(),
        provideRouter([
          {
            path: 'monitoring',
            component: MonitoringPageComponent,
            children: [
              { path: '', pathMatch: 'full', redirectTo: 'metrics' },
              { path: 'metrics', component: TabComponent },
              { path: 'logs', component: TabComponent },
              { path: 'audit', component: TabComponent }
            ]
          }
        ])
      ]
    });
  });

  test('should display the tab of the URL, the metrics by default', async () => {
    const harness = await RouterTestingHarness.create('/monitoring');
    const root = page.elementLocator(harness.fixture.nativeElement);

    await expect.element(root.getByRole('heading', { level: 1 })).toHaveTextContent('Monitoring');
    const tabs = root.getByRole('link');
    expect(tabs.elements().map(tab => tab.textContent)).toEqual(['Metrics', 'Logs', 'Audit']);
    await expect.element(root.getByRole('link', { name: 'Metrics' })).toHaveAttribute('aria-current', 'page');
    await expect.element(root.getByCss('#tab-content')).toBeInTheDocument();

    await root.getByRole('link', { name: 'Audit' }).click();
    await harness.fixture.whenStable();

    expect(TestBed.inject(Router).url).toBe('/monitoring/audit');
    await expect.element(root.getByRole('link', { name: 'Audit' })).toHaveAttribute('aria-current', 'page');
    await expect.element(root.getByRole('link', { name: 'Metrics' })).not.toHaveAttribute('aria-current');
  });
});

describe('the pages the Monitoring page replaced', () => {
  beforeEach(() => {
    // the guards of the authenticated pages are not under test
    const pages = ROUTES.find(route => route.children?.some(child => child.path === 'monitoring'))!.children!;
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          ...pages.filter(route => route.path === 'logs' || route.path === 'audit'),
          { path: 'monitoring/:tab', component: TabComponent }
        ])
      ]
    });
  });

  test.each([
    ['/logs?levels=error&scopeIds=south1', '/monitoring/logs?levels=error&scopeIds=south1'],
    ['/audit?entityType=engine', '/monitoring/audit?entityType=engine'],
    ['/logs', '/monitoring/logs']
  ])('should redirect %s to its tab, keeping its search', async (url, expected) => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(url);

    expect(TestBed.inject(Router).url).toBe(expected);
  });
});

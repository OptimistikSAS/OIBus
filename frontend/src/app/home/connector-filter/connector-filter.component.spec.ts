import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { TranslateService } from '@ngx-translate/core';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { UrlState } from '../../shared/url-state';
import { SOUTH_FILTER_PARAMS } from './connector-filter';
import { ConnectorFilterComponent } from './connector-filter.component';

@Component({
  template: `<oib-connector-filter side="south" [params]="params" [connectors]="souths" />`,
  imports: [ConnectorFilterComponent],
  providers: [UrlState],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class HostComponent {
  readonly params = SOUTH_FILTER_PARAMS;
  // South 1 (folder scanner, enabled), South 2 (Microsoft SQL Server, disabled), South 3 (OPC UA, enabled)
  readonly souths = testData.south.listLight;
}

class ConnectorFilterComponentTester {
  readonly fixture = TestBed.createComponent(HostComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly name = this.root.getByCss('#south-filter-name');
  readonly types = this.root.getByCss('#south-filter-types [ngbDropdownToggle]');
  readonly typeOptions = page.getByCss('.dropdown-menu.show [ngbDropdownItem]');
  readonly status = this.root.getByCss('#south-filter-status');
  readonly filterCount = this.root.getByCss('.filter-count');
  readonly resetFilters = this.root.getByRole('button', { name: 'Reset filters' });
}

describe('ConnectorFilterComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideRouter([]), provideI18nTesting()] });
  });

  async function createTester(url: string): Promise<ConnectorFilterComponentTester> {
    await TestBed.inject(Router).navigateByUrl(url);
    return new ConnectorFilterComponentTester();
  }

  function queryParams() {
    const router = TestBed.inject(Router);
    return router.parseUrl(router.url).queryParams;
  }

  test('should show the filter of the URL, and how many connectors it shows', async () => {
    const tester = await createTester('/?southName=south&southType=opcua&southType=folder-scanner&southStatus=enabled');

    await expect.element(tester.name).toHaveValue('south');
    await expect.element(tester.types).toHaveTextContent('Folder scanner, OPC UA®');
    await expect.element(tester.status).toHaveDisplayValue('Enabled');
    await expect.element(tester.filterCount).toHaveTextContent('2 of 3');
  });

  test('should offer the types of the connectors, in the order of their names', async () => {
    const tester = await createTester('/');
    await expect.element(tester.filterCount).not.toBeInTheDocument();

    await tester.types.click();

    await expect.element(tester.typeOptions).toHaveLength(3);
    await expect.element(tester.typeOptions.nth(0)).toHaveTextContent('Folder scanner');
    await expect.element(tester.typeOptions.nth(1)).toHaveTextContent('Microsoft SQL Server™');
    await expect.element(tester.typeOptions.nth(2)).toHaveTextContent('OPC UA®');
  });

  test('should name the types again once the translations change', async () => {
    const tester = await createTester('/');
    await tester.types.click();
    await expect.element(tester.typeOptions.nth(0)).toHaveTextContent('Folder scanner');

    TestBed.inject(TranslateService).setTranslation('en', { enums: { 'oibus-south-type': { mssql: 'A database' } } }, true);

    await expect.element(tester.typeOptions.nth(0)).toHaveTextContent('A database');
  });

  test('should keep the filter in the URL, and reset it', async () => {
    const tester = await createTester('/?other=kept');

    await tester.name.fill('south');
    await tester.status.selectOptions('Disabled');
    await tester.types.click();
    await tester.typeOptions.nth(1).click();

    await vi.waitFor(() =>
      expect(queryParams()).toEqual({ southName: 'south', southStatus: 'disabled', southType: 'mssql', other: 'kept' })
    );
    await expect.element(tester.filterCount).toHaveTextContent('1 of 3');

    await tester.resetFilters.click();

    await vi.waitFor(() => expect(queryParams()).toEqual({ other: 'kept' }));
    await expect.element(tester.name).toHaveValue('');
    await expect.element(tester.status).toHaveDisplayValue('All statuses');
  });
});

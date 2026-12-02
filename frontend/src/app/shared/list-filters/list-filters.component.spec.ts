import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormControl } from '@angular/forms';

import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { FilterGroup, ListFiltersComponent, translatedChips } from './list-filters.component';

@Component({
  template: `<oib-list-filters
    [searchControl]="search"
    searchPlaceholder="engine.scan-mode.search"
    [shown]="1"
    [total]="total()"
    [filtered]="filtered()"
    [groups]="groups()"
    (toggleFilter)="toggle($event)"
    (clearFilter)="clear($event)"
    (resetFilters)="reset()"
  />`,
  imports: [ListFiltersComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class HostComponent {
  readonly search = new FormControl('', { nonNullable: true });
  readonly total = signal(3);
  readonly filtered = signal(true);
  readonly groups = signal<Array<FilterGroup>>([
    {
      name: 'type',
      label: 'engine.scan-mode.filters.type',
      chips: translatedChips(['cron', 'interval'], 'engine.scan-mode.type-'),
      active: ['cron']
    },
    { name: 'key', label: 'engine.certificate.filters.keyType', chips: [{ value: 'rsa', label: 'RSA', translated: false }], active: [] }
  ]);
  readonly toggle = vi.fn();
  readonly clear = vi.fn();
  readonly reset = vi.fn();
}

describe('ListFiltersComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideI18nTesting()] }));

  test('should search, toggle and clear the filters, and reset them all', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    const host = fixture.componentInstance;
    const root = page.elementLocator(fixture.nativeElement);

    await root.getByLabelText('Search by name, description or cron').fill('every');
    expect(host.search.value).toBe('every');

    await expect.element(root.getByRole('button', { name: 'Cron', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await root.getByRole('button', { name: 'Interval', exact: true }).click();
    expect(host.toggle).toHaveBeenCalledWith({ group: 'type', value: 'interval' });
    await root.getByRole('button', { name: 'RSA', exact: true }).click();
    expect(host.toggle).toHaveBeenCalledWith({ group: 'key', value: 'rsa' });

    await root.getByRole('button', { name: 'Clear Type' }).click();
    expect(host.clear).toHaveBeenCalledWith('type');
    await expect.element(root.getByRole('button', { name: 'Clear Key type' })).not.toBeInTheDocument();

    await expect.element(root.getByText('1 of 3')).toBeVisible();
    await root.getByRole('button', { name: 'Reset filters' }).click();
    expect(host.reset).toHaveBeenCalledOnce();
  });

  test('should not show the filters of an empty list', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.total.set(0);
    const root = page.elementLocator(fixture.nativeElement);

    await expect.element(root.getByRole('button', { name: 'Cron', exact: true })).not.toBeInTheDocument();
  });
});

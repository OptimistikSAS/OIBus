import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { FilterSummaryComponent } from './filter-summary.component';

@Component({
  template: `<oi-filter-summary
    [shown]="shown()"
    [total]="5"
    [filtered]="filtered()"
    [emptyState]="emptyState()"
    (resetFilters)="reset()"
  />`,
  imports: [FilterSummaryComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class HostComponent {
  readonly shown = signal(2);
  readonly filtered = signal(true);
  readonly emptyState = signal(false);
  readonly reset = vi.fn();
}

describe('FilterSummaryComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideI18nTesting()] }));

  test('should tell how many elements are shown, and reset the filters', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    const root = page.elementLocator(fixture.nativeElement);

    await expect.element(root.getByText('2 of 5')).toBeInTheDocument();
    await root.getByRole('button', { name: 'Reset filters' }).click();

    expect(fixture.componentInstance.reset).toHaveBeenCalledOnce();
  });

  test('should display nothing when no filter is active', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.filtered.set(false);
    const root = page.elementLocator(fixture.nativeElement);

    await expect.element(root.getByRole('button', { name: 'Reset filters' })).not.toBeInTheDocument();
    await expect.element(root.getByText('2 of 5')).not.toBeInTheDocument();
  });

  test('should leave the reset to the empty state of the list when there is one', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.shown.set(0);
    const reset = page.elementLocator(fixture.nativeElement).getByRole('button', { name: 'Reset filters' });

    await expect.element(reset).toBeInTheDocument();
    fixture.componentInstance.emptyState.set(true);
    await expect.element(reset).not.toBeInTheDocument();
  });
});

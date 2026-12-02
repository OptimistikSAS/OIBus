import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { createMock } from '../../../test/vitest-create-mock';
import { MockModalService, provideModalTesting } from '../mock-modal.service.testing';
import { Usage } from './usage';
import { UsageSummaryComponent } from './usage-summary.component';
import { UsagesModalComponent } from './usages-modal.component';

const usages: Array<Usage> = [
  { category: 'south', name: 'South 1', link: ['/south', 's1'], details: [] },
  { category: 'south', name: 'South 2', link: ['/south', 's2'], details: [] },
  { category: 'engine', name: 'OIBus', link: ['/engine'], details: [] }
];

@Component({
  template: `<oib-usage-summary [usages]="usages()" [unavailable]="unavailable()" name="Every minute" />`,
  imports: [UsageSummaryComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class HostComponent {
  readonly usages = signal<Array<Usage> | null>(usages);
  readonly unavailable = signal(false);
}

describe('UsageSummaryComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideI18nTesting(), provideModalTesting()] }));

  test('should count the users by category, and show them in a modal', async () => {
    const modalService: MockModalService<UsagesModalComponent> = TestBed.inject(MockModalService);
    const modal = createMock(UsagesModalComponent);
    modalService.mockClosedModal(modal);
    const fixture = TestBed.createComponent(HostComponent);
    const root = page.elementLocator(fixture.nativeElement);

    const button = root.getByRole('button', { name: 'Show what uses Every minute' });
    await expect.element(button).toHaveTextContent('South2Engine1');
    await button.click();

    expect(modal.prepare).toHaveBeenCalledWith('Every minute', usages);
  });

  test('should tell an element is unused, and nothing while the usages are loaded', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    const root = page.elementLocator(fixture.nativeElement);

    fixture.componentInstance.usages.set([]);
    await expect.element(root.getByText('Unused')).toBeVisible();

    fixture.componentInstance.usages.set(null);
    await expect.element(root.getByText('Unused')).not.toBeInTheDocument();
    await expect.element(root.getByRole('button')).not.toBeInTheDocument();
  });

  test('should tell when the usages could not be loaded', async () => {
    const fixture = TestBed.createComponent(HostComponent);
    fixture.componentInstance.unavailable.set(true);
    const root = page.elementLocator(fixture.nativeElement);

    await expect.element(root.getByText('Unavailable')).toBeVisible();
    await expect.element(root.getByRole('button')).not.toBeInTheDocument();
  });
});

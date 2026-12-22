import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { UnavailableDirective } from './unavailable.directive';

@Component({
  template: `<button type="button" (click)="clicks.set(clicks() + 1)" [oiUnavailable]="unavailable()">Import</button>`,
  imports: [UnavailableDirective],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class TestUnavailableWrapper {
  readonly unavailable = signal(true);
  readonly clicks = signal(0);
}

describe('UnavailableDirective', () => {
  test('should keep an unavailable button focusable, without its action', async () => {
    const fixture = TestBed.createComponent(TestUnavailableWrapper);
    const button = page.elementLocator(fixture.nativeElement).getByRole('button');

    await expect.element(button).toHaveAttribute('aria-disabled', 'true');
    // the browser provider waits for the button to be enabled: clicked as a user who does not know would
    (button.element() as HTMLButtonElement).click();
    (button.element() as HTMLButtonElement).focus();
    expect(fixture.componentInstance.clicks()).toBe(0);
    await expect.element(button).toHaveFocus();

    fixture.componentInstance.unavailable.set(false);
    await expect.element(button).not.toHaveAttribute('aria-disabled');
    await button.click();
    expect(fixture.componentInstance.clicks()).toBe(1);
  });
});

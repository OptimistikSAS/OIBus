import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { NgbDropdown, NgbDropdownButtonItem, NgbDropdownItem, NgbDropdownMenu, NgbDropdownToggle } from '@ng-bootstrap/ng-bootstrap';
import { beforeEach, describe, expect, test } from 'vitest';
import { page, userEvent } from 'vitest/browser';

import { MenuFocusDirective } from './menu-focus.directive';
import { UnavailableDirective } from './unavailable.directive';

@Component({
  template: `
    <div ngbDropdown container="body">
      <button type="button" ngbDropdownToggle #menuToggle>Actions</button>
      <div ngbDropdownMenu [oiMenuFocus]="menuToggle">
        <button type="button" ngbDropdownItem (click)="run()">Delete</button>
        <button type="button" ngbDropdownItem [oiUnavailable]="true">Revoke</button>
      </div>
    </div>
  `,
  imports: [
    NgbDropdown,
    NgbDropdownToggle,
    NgbDropdownMenu,
    NgbDropdownItem,
    NgbDropdownButtonItem,
    MenuFocusDirective,
    UnavailableDirective
  ],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class TestMenuWrapper {
  /** What has the focus when the action runs: what a modal gives it back to */
  readonly focusedByAction = signal<string | null>(null);

  run() {
    this.focusedByAction.set(document.activeElement!.textContent);
  }
}

describe('MenuFocusDirective', () => {
  let component: TestMenuWrapper;
  const toggle = page.getByRole('button', { name: 'Actions' });

  beforeEach(async () => {
    component = TestBed.createComponent(TestMenuWrapper).componentInstance;
    await toggle.click();
  });

  test('should focus the toggle before the action runs', async () => {
    const action = page.getByRole('button', { name: 'Delete' });
    (action.element() as HTMLButtonElement).focus();
    await userEvent.keyboard('{Enter}');

    expect(component.focusedByAction()).toBe('Actions');
    await expect.element(toggle).toHaveFocus();
    await expect.element(page.getByCss('.dropdown-menu.show')).not.toBeInTheDocument();
  });

  test('should leave the focus on an unavailable action', async () => {
    const action = page.getByRole('button', { name: 'Revoke' });
    (action.element() as HTMLButtonElement).focus();
    (action.element() as HTMLButtonElement).click();

    await expect.element(action).toHaveFocus();
  });
});

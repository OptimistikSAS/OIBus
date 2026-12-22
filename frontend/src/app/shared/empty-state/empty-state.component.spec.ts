import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { EmptyStateComponent, EmptyStateKind } from './empty-state.component';

@Component({
  template: `
    <oi-empty-state [kind]="kind()" heading="north.none" [description]="description()" [compact]="compact()">
      <button type="button" (click)="clicked.set(true)">Act</button>
    </oi-empty-state>
  `,
  imports: [EmptyStateComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class TestEmptyStateWrapper {
  readonly kind = signal<EmptyStateKind>('empty');
  readonly description = signal<string | undefined>(undefined);
  readonly compact = signal(false);
  readonly clicked = signal(false);
}

class EmptyStateComponentTester {
  readonly fixture = TestBed.createComponent(TestEmptyStateWrapper);
  readonly host = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly emptyState = this.root.getByCss('oi-empty-state');
  readonly heading = this.root.getByCss('.empty-state-heading');
  readonly icon = this.root.getByCss('.fa-solid');
  readonly description = this.root.getByCss('.empty-state-description');
}

describe('EmptyStateComponent', () => {
  let tester: EmptyStateComponentTester;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
    tester = new EmptyStateComponentTester();
  });

  test('should tell what is missing, and how to get it when given', async () => {
    await expect.element(tester.heading).toHaveTextContent('No north connector yet');
    await expect.element(tester.icon).toHaveClass('fa-inbox');
    await expect.element(tester.description).not.toBeInTheDocument();

    tester.host.description.set('north.none-hint');
    await expect.element(tester.description).toMatchTextContent('Create one to send the data');
  });

  test('should show why there is nothing', async () => {
    tester.host.kind.set('no-results');
    await expect.element(tester.icon).toHaveClass('fa-magnifying-glass');
    await expect.element(tester.emptyState).not.toHaveClass('error');

    tester.host.kind.set('error');
    await expect.element(tester.icon).toHaveClass('fa-triangle-exclamation');
    await expect.element(tester.emptyState).toHaveClass('error');
  });

  test('should project its action', async () => {
    tester.host.compact.set(true);
    await expect.element(tester.emptyState).toHaveClass('compact');
    await tester.root.getByRole('button', { name: 'Act' }).click();
    expect(tester.host.clicked()).toBe(true);
  });
});

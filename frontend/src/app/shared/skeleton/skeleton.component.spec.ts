import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { SkeletonComponent } from './skeleton.component';

class SkeletonComponentTester {
  readonly fixture = TestBed.createComponent(SkeletonComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly lines = this.root.getByCss('.skeleton-line');
}

describe('SkeletonComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting()] });
  });

  test('should tell that the content is loading, with as many lines as asked', async () => {
    const tester = new SkeletonComponentTester();
    await expect.element(tester.root).toHaveTextContent('Loading');
    await expect.element(tester.root).toHaveAttribute('role', 'status');
    await expect.element(tester.lines).toHaveLength(5);

    tester.fixture.componentRef.setInput('rows', 2);
    await expect.element(tester.lines).toHaveLength(2);
  });
});

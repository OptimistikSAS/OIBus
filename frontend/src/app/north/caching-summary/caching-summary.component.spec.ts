import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import testData from '../../../test/test-data';
import { CachingSummaryComponent } from './caching-summary.component';

class CachingSummaryComponentTester {
  readonly fixture = TestBed.createComponent(CachingSummaryComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly toggle = this.root.getByRole('button');

  constructor() {
    this.fixture.componentRef.setInput('caching', testData.north.list[0].caching);
  }
}

describe('CachingSummaryComponent', () => {
  beforeEach(() => TestBed.configureTestingModule({ providers: [provideI18nTesting()] }));

  test('should show when and how fast the cache is sent, the errors and the archive on demand', async () => {
    const tester = new CachingSummaryComponentTester();

    await expect.element(tester.root).toMatchTextContent(/Trigger conditions.*Throttling/);
    await expect.element(tester.root).not.toMatchTextContent(/Errors|Archive/);
    await expect.element(tester.toggle).toHaveTextContent('Show more');
    await expect.element(tester.toggle).toHaveAttribute('aria-expanded', 'false');

    await tester.toggle.click();
    await expect.element(tester.root).toMatchTextContent(/Trigger conditions.*Throttling.*Errors.*Archive/);
    await expect.element(tester.toggle).toHaveTextContent('Show less');
    await expect.element(tester.toggle).toHaveAttribute('aria-expanded', 'true');

    await tester.toggle.click();
    await expect.element(tester.root).not.toMatchTextContent(/Errors|Archive/);
  });
});

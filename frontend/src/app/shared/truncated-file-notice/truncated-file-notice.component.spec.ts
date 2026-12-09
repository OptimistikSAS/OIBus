import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { TruncatedFileNoticeComponent } from './truncated-file-notice.component';

class TruncatedFileNoticeComponentTester {
  readonly fixture = TestBed.createComponent(TruncatedFileNoticeComponent);
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly notice = this.root.getByRole('status');
}

describe('TruncatedFileNoticeComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      imports: [TruncatedFileNoticeComponent],
      providers: [provideI18nTesting()]
    });
  });

  test('should tell the part read, out of the size of the file', async () => {
    const tester = new TruncatedFileNoticeComponentTester();
    tester.fixture.componentRef.setInput('truncation', { size: 1024 * 1024, totalSize: 3 * 1024 * 1024 });

    await expect.element(tester.notice).toHaveTextContent('Only the start of the file is read and tested: 1.0 / 3.0 MB');
  });

  test('should tell the part read when the size of the file is not known', async () => {
    const tester = new TruncatedFileNoticeComponentTester();
    tester.fixture.componentRef.setInput('truncation', { size: 2048, totalSize: null });

    await expect.element(tester.notice).toHaveTextContent('Only the start of the file is read and tested: 2.0 kB');
  });
});

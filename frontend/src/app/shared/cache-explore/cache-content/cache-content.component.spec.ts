import { ChangeDetectionStrategy, Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { beforeEach, describe, expect, test } from 'vitest';
import { page } from 'vitest/browser';

import { CacheContentEntry, DataFolderType } from '@oibus/shared/domain/engine.model';
import { CacheOperation } from '@oibus/shared/internal/engine.model';

import { provideI18nTesting } from '../../../../i18n/mock-i18n';
import { provideCurrentUser } from '../../current-user-testing';
import { ObservableState } from '../../save-button/save-button.component';
import { CacheContentComponent } from './cache-content.component';

@Component({
  selector: 'oi-test-cache-content-component',
  template: `
    <oi-cache-content
      [cacheType]="cacheType()"
      [cacheContentFiles]="files()"
      [transformerNames]="transformerNames"
      [size]="size()"
      [notShown]="notShown()"
      [notShownAtLeast]="notShownAtLeast()"
      (operation)="operations.set([...operations(), $event])"
      [state]="state"
    />
  `,
  imports: [CacheContentComponent],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class TestComponent {
  readonly cacheType = signal<DataFolderType>('cache');
  readonly files = signal<Array<CacheContentEntry>>([]);
  readonly size = signal(0);
  readonly notShown = signal(0);
  readonly notShownAtLeast = signal(false);
  readonly transformerNames = new Map([['transformer-1', 'JSON to CSV']]);
  readonly state = new ObservableState();
  readonly operations = signal<Array<CacheOperation>>([]);
}

class CacheContentComponentTester {
  readonly fixture = TestBed.createComponent(TestComponent);
  readonly host = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly title = this.root.getByCss('.oi-section-title');
  readonly rows = this.root.getByCss('tbody tr');
  readonly filenames = this.root.getByCss('tbody td.filename');
  readonly transformers = this.root.getByCss('tbody td.transformer');
  readonly notTransformed = this.root.getByCss('tbody td.transformer .not-transformed');
  readonly tooltip = page.getByRole('tooltip');
  readonly attempts = this.root.getByCss('tbody td.attempts');
  readonly errorReasons = this.root.getByCss('tbody td.error-reason');
  readonly headers = this.root.getByCss('thead th');
  readonly emptyContainer = this.root.getByCss('.empty-state-heading');
  readonly selectAllButton = this.root.getByRole('button', { name: 'Select all' });
  readonly unselectAllButton = this.root.getByRole('button', { name: 'Unselect all' });
  readonly selectedCounter = this.root.getByCss('#mass-actions-dropdown');
  readonly removeSelectedButton = this.root.getByRole('button', { name: 'Remove selected content' });
  readonly sortByDate = this.root.getByRole('button', { name: 'Creation date' });
  readonly sortByName = this.root.getByRole('button', { name: 'Filename' });
  readonly sortBySize = this.root.getByRole('button', { name: 'Size' });
  readonly pages = this.root.getByRole('navigation');
  readonly notShown = this.root.getByCss('#not-shown');

  checkbox(filename: string) {
    return this.root.getByRole('checkbox', { name: filename });
  }

  rowAction(rowIndex: number, name: string) {
    return this.rows.nth(rowIndex).getByRole('button', { name });
  }

  async expectFilenames(filenames: Array<string>) {
    await expect.element(this.filenames).toHaveLength(filenames.length);
    expect(this.filenames.elements().map(cell => cell.textContent?.trim())).toEqual(filenames);
  }
}

function cacheFile(index: number, contentFile: string, contentSize: number, createdAt: string): CacheContentEntry {
  return {
    filename: `file-${index}.json`,
    metadata: { contentFile, contentSize, numberOfElement: 1, createdAt, contentType: 'file' },
    attempts: 0,
    lastAttemptAt: null,
    errorReason: null,
    transformerId: null,
    transformationInput: false
  };
}

const files: Array<CacheContentEntry> = [
  cacheFile(1, 'b.csv', 300, '2024-01-01T10:00:00.000Z'),
  cacheFile(2, 'c.csv', 100, '2024-01-03T10:00:00.000Z'),
  cacheFile(3, 'a.csv', 200, '2024-01-02T10:00:00.000Z')
];

describe('CacheContentComponent', () => {
  let tester: CacheContentComponentTester;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideI18nTesting(), provideCurrentUser()]
    });
    tester = new CacheContentComponentTester();
  });

  test.each([
    { cacheType: 'cache' as const, title: 'Cache folder', empty: 'No file in cache folder' },
    { cacheType: 'error' as const, title: 'Error folder', empty: 'No file in error folder' },
    { cacheType: 'archive' as const, title: 'Archive folder', empty: 'No file in archive folder' }
  ])('should display an empty $cacheType folder', async ({ cacheType, title, empty }) => {
    tester.host.cacheType.set(cacheType);

    await expect.element(tester.title).toMatchTextContent(new RegExp(`^${title}0 B`));
    await expect.element(tester.emptyContainer).toHaveTextContent(empty);
    await expect.element(tester.rows).toHaveLength(0);
    await expect.element(tester.removeSelectedButton).not.toBeInTheDocument();
  });

  test('should display the files, the most recent first', async () => {
    tester.host.files.set(files);
    tester.host.size.set(600);

    await expect.element(tester.title).toMatchTextContent(/^Cache folder\(3\)600 B/);
    await tester.expectFilenames(['c.csv', 'a.csv', 'b.csv']);
    await expect.element(tester.rows.nth(0)).toMatchTextContent(/100 B/);
    await expect.element(tester.pages).not.toBeInTheDocument();
  });

  test('should say how many contents are not shown', async () => {
    tester.host.files.set(files);
    await expect.element(tester.notShown).not.toBeInTheDocument();

    tester.host.notShown.set(12000);

    await expect
      .element(tester.notShown)
      .toHaveTextContent('12,000 more recent contents match the search but are not shown. Narrow the search to see them.');

    tester.host.notShownAtLeast.set(true);

    await expect.element(tester.notShown).toMatchTextContent(/^12,000\+ more recent contents/);
  });

  test('should display the transformer and the failed attempts of the files in cache', async () => {
    tester.host.files.set([
      { ...files[0], transformerId: 'transformer-1', attempts: 2, lastAttemptAt: '2024-01-04T10:00:00.000Z', errorReason: 'HTTP 413' },
      { ...files[1], transformerId: 'removed-transformer' },
      files[2]
    ]);

    await tester.expectFilenames(['c.csv', 'a.csv', 'b.csv']);
    expect(tester.headers.elements().map(header => header.textContent?.trim())).toEqual([
      '',
      'Creation date',
      'Filename',
      'Size',
      'Transformer',
      'Failed attempts',
      ''
    ]);
    expect(tester.transformers.elements().map(cell => cell.textContent?.trim())).toEqual(['removed-transformer', '', 'JSON to CSV']);
    expect(tester.attempts.elements().map(cell => cell.textContent?.trim())).toEqual(['0', '0', '2']);
    await expect.element(tester.errorReasons).toHaveLength(0);
  });

  test('should display why the files are in error', async () => {
    tester.host.cacheType.set('error');
    tester.host.files.set([{ ...files[0], attempts: 4, errorReason: 'HTTP 413' }, files[1]]);

    await tester.expectFilenames(['c.csv', 'b.csv']);
    expect(tester.errorReasons.elements().map(cell => cell.textContent?.trim())).toEqual(['', 'HTTP 413']);
    await expect.element(tester.attempts).toHaveLength(0);
  });

  test('should mark the inputs of failed transformations as not transformed', async () => {
    tester.host.cacheType.set('error');
    tester.host.files.set([
      { ...files[0], transformerId: 'transformer-1', transformationInput: true, errorReason: 'Transformation failed: boom' },
      files[1]
    ]);

    await tester.expectFilenames(['c.csv', 'b.csv']);
    await expect.element(tester.notTransformed).toHaveLength(1);
    await expect.element(tester.notTransformed).toHaveTextContent('Not transformed');
    // The second file, cached first, is shown first
    await expect.element(tester.transformers.nth(1)).toMatchTextContent(/JSON to CSV$/);
    await expect.element(tester.transformers.nth(0)).toHaveTextContent('');
    await tester.notTransformed.hover();
    await expect.element(tester.tooltip).toMatchTextContent(/^Kept as it came because its transformation failed/);
  });

  test('should mark the contents written to disk, waiting for their transformation, as not transformed', async () => {
    tester.host.cacheType.set('cache');
    tester.host.files.set([{ ...files[0], transformationInput: true }, files[1]]);

    await expect.element(tester.notTransformed).toHaveLength(1);
    await tester.notTransformed.hover();
    await expect.element(tester.tooltip).toMatchTextContent(/^Written to disk because the queue was full or OIBus stopped/);
  });

  test('should paginate the files', async () => {
    tester.host.files.set(
      Array.from({ length: 20 }, (_, i) => cacheFile(i, `file-${i}.csv`, i, `2024-01-01T10:${String(i).padStart(2, '0')}:00.000Z`))
    );

    await expect.element(tester.rows).toHaveLength(15);
    await expect.element(tester.filenames.nth(0)).toHaveTextContent('file-19.csv');

    await tester.pages.getByRole('link', { name: '2' }).click();

    await expect.element(tester.rows).toHaveLength(5);
    await expect.element(tester.filenames.nth(0)).toHaveTextContent('file-4.csv');
  });

  describe('Sorting', () => {
    beforeEach(() => tester.host.files.set(files));

    test('should sort by date: descending, unsorted, ascending', async () => {
      await tester.expectFilenames(['c.csv', 'a.csv', 'b.csv']);
      await expect.element(tester.sortByDate.getByCss('.fa-sort-down')).toBeInTheDocument();

      await tester.sortByDate.click();
      await tester.expectFilenames(['b.csv', 'c.csv', 'a.csv']);
      await expect.element(tester.sortByDate.getByCss('.fa-sort')).toBeInTheDocument();

      await tester.sortByDate.click();
      await tester.expectFilenames(['b.csv', 'a.csv', 'c.csv']);
      await expect.element(tester.sortByDate.getByCss('.fa-sort-up')).toBeInTheDocument();
    });

    test('should sort by name', async () => {
      await tester.sortByName.click();
      await tester.expectFilenames(['c.csv', 'b.csv', 'a.csv']);

      await tester.sortByName.click();
      await tester.sortByName.click();
      await tester.expectFilenames(['a.csv', 'b.csv', 'c.csv']);
    });

    test('should sort by size', async () => {
      await tester.sortBySize.click();
      await tester.expectFilenames(['b.csv', 'a.csv', 'c.csv']);

      await tester.sortBySize.click();
      await tester.sortBySize.click();
      await tester.expectFilenames(['c.csv', 'a.csv', 'b.csv']);
    });
  });

  describe('Selection', () => {
    beforeEach(() => tester.host.files.set(files));

    test('should select individual files', async () => {
      await expect.element(tester.selectedCounter).not.toBeInTheDocument();
      await expect.element(tester.unselectAllButton).toBeDisabled();

      await tester.checkbox('a.csv').click();

      await expect.element(tester.checkbox('a.csv')).toBeChecked();
      await expect.element(tester.selectedCounter).toHaveTextContent('1 selected');
      await expect.element(tester.unselectAllButton).toBeEnabled();

      await tester.checkbox('a.csv').click();
      await expect.element(tester.selectedCounter).not.toBeInTheDocument();
    });

    test('should select and unselect all files', async () => {
      await tester.selectAllButton.click();

      await expect.element(tester.selectedCounter).toHaveTextContent('3 selected');
      await expect.element(tester.checkbox('b.csv')).toBeChecked();
      await expect.element(tester.selectAllButton).toBeDisabled();

      await tester.unselectAllButton.click();

      await expect.element(tester.selectedCounter).not.toBeInTheDocument();
      await expect.element(tester.checkbox('b.csv')).not.toBeChecked();
    });

    test('should reset the selection when the files change', async () => {
      await tester.selectAllButton.click();
      await expect.element(tester.selectedCounter).toHaveTextContent('3 selected');

      tester.host.files.set(files.slice(1));

      await expect.element(tester.rows).toHaveLength(2);
      await expect.element(tester.selectedCounter).not.toBeInTheDocument();
    });
  });

  test.each([
    { cacheType: 'cache' as const, button: 'Error selected content', operation: { action: 'move', source: 'cache', destination: 'error' } },
    {
      cacheType: 'cache' as const,
      button: 'Archive selected content',
      operation: { action: 'move', source: 'cache', destination: 'archive' }
    },
    { cacheType: 'cache' as const, button: 'Remove selected content', operation: { action: 'remove', folder: 'cache' } },
    { cacheType: 'error' as const, button: 'Retry selected content', operation: { action: 'move', source: 'error', destination: 'cache' } },
    {
      cacheType: 'error' as const,
      button: 'Archive selected content',
      operation: { action: 'move', source: 'error', destination: 'archive' }
    },
    {
      cacheType: 'archive' as const,
      button: 'Replay selected content',
      operation: { action: 'move', source: 'archive', destination: 'cache' }
    },
    { cacheType: 'archive' as const, button: 'Remove selected content', operation: { action: 'remove', folder: 'archive' } }
  ])('should emit the operation of "$button" on the selected files of the $cacheType folder', async ({ cacheType, button, operation }) => {
    tester.host.cacheType.set(cacheType);
    tester.host.files.set(files);
    await tester.checkbox('a.csv').click();
    await tester.checkbox('b.csv').click();

    // the actions on the selected files are in the dropdown of the selection counter
    await tester.selectedCounter.click();
    await tester.root.getByRole('button', { name: button, exact: true }).click();

    expect(tester.host.operations()).toEqual([{ ...operation, filenames: ['file-3.json', 'file-1.json'] }]);
  });

  test.each([
    { cacheType: 'cache' as const, button: 'Error content', operation: { action: 'move', source: 'cache', destination: 'error' } },
    { cacheType: 'cache' as const, button: 'Archive content', operation: { action: 'move', source: 'cache', destination: 'archive' } },
    { cacheType: 'error' as const, button: 'Retry content', operation: { action: 'move', source: 'error', destination: 'cache' } },
    { cacheType: 'error' as const, button: 'Archive content', operation: { action: 'move', source: 'error', destination: 'archive' } },
    { cacheType: 'archive' as const, button: 'Replay content', operation: { action: 'move', source: 'archive', destination: 'cache' } },
    { cacheType: 'archive' as const, button: 'Remove content', operation: { action: 'remove', folder: 'archive' } }
  ])('should emit the operation of "$button" on a file of the $cacheType folder', async ({ cacheType, button, operation }) => {
    tester.host.cacheType.set(cacheType);
    tester.host.files.set(files);

    await tester.rowAction(0, button).click();

    expect(tester.host.operations()).toEqual([{ ...operation, filenames: ['file-2.json'] }]);
  });

  test('should emit a view operation', async () => {
    tester.host.cacheType.set('error');
    tester.host.files.set(files);

    await tester.rowAction(1, 'View content').click();

    expect(tester.host.operations()).toEqual([{ action: 'view', folder: 'error', filename: 'file-3.json' }]);
  });

  test('should disable the file actions while an operation is pending', async () => {
    tester.host.files.set(files);
    await expect.element(tester.rowAction(0, 'Remove content')).toBeEnabled();

    tester.host.state.isPending.next(true);

    await expect.element(tester.rowAction(0, 'Remove content')).toBeDisabled();
    await expect.element(tester.rowAction(0, 'View content')).toBeDisabled();
  });
});

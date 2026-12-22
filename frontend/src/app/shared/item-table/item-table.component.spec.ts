import { ChangeDetectionStrategy, Component, computed, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';

import { NgbDropdownItem } from '@ng-bootstrap/ng-bootstrap';
import { beforeEach, describe, expect, test, vi } from 'vitest';
import { page } from 'vitest/browser';

import { provideI18nTesting } from '../../../i18n/mock-i18n';
import { provideCurrentUser } from '../current-user-testing';
import { builtInSortValue, ItemSelection } from './item-table';
import { ItemTableComponent } from './item-table.component';
import { ITEM_TABLE_TEMPLATES } from './item-table-templates';

interface TestItem {
  name: string;
  description?: string | null;
  enabled: boolean;
  group: string;
  createdAt?: string;
  createdBy?: { friendlyName: string };
  updatedAt?: string;
  updatedBy?: { friendlyName: string };
}

const buildItem = (name: string, enabled: boolean, group: string, createdAt = '2024-01-01T00:00:00.000Z'): TestItem => ({
  name,
  enabled,
  group,
  createdAt,
  createdBy: { friendlyName: 'creator' },
  updatedAt: createdAt,
  updatedBy: { friendlyName: 'editor' }
});

@Component({
  template: `
    <oi-item-table
      [items]="items()"
      translationPrefix="south.items"
      [showDates]="showDates()"
      [extraFilter]="groupFilter()"
      [extraFiltered]="groupFiltered()"
      [urlPrefix]="urlPrefix()"
      (resetExtraFilters)="groupFilter.set(allGroups)"
      [sortValue]="sortValue"
      [(selection)]="selection"
      (enableSelected)="enableSelected()"
      (disableSelected)="disableSelected()"
      (deleteSelected)="deleteSelected()"
      (itemHover)="hovered.set($event)"
      [viewable]="viewable()"
      (view)="view($event)"
      (edit)="edit($event)"
    >
      <ng-template oiItemTableFilters>
        <button type="button" id="only-group-a" (click)="onlyGroupA()">Only group A</button>
      </ng-template>
      <ng-template oiItemTableHeaders let-sortIcon="sortIcon" let-toggleSort="toggleSort">
        <th>
          <button type="button" class="group-sort" (click)="toggleSort('group')">
            Group
            <span class="fa-solid {{ sortIcon('group') }}" aria-hidden="true"></span>
          </button>
        </th>
      </ng-template>
      <ng-template [oiItemTableCells]="items()" let-item>
        <td class="group-cell">{{ item.group }}</td>
      </ng-template>
      <ng-template oiItemTableMassActions>
        <button type="button" (click)="moveSelected()">Move</button>
      </ng-template>
      <ng-template [oiItemTableMenu]="items()" let-item>
        <button type="button" ngbDropdownItem (click)="duplicate(item)">Duplicate</button>
      </ng-template>
    </oi-item-table>
  `,
  imports: [ItemTableComponent, ...ITEM_TABLE_TEMPLATES, NgbDropdownItem],
  changeDetection: ChangeDetectionStrategy.OnPush
})
class HostComponent {
  readonly items = signal<Array<TestItem>>([
    buildItem('item b', true, 'B'),
    { ...buildItem('item a', false, 'A'), description: 'The first item' },
    buildItem('item c', true, 'A')
  ]);
  readonly showDates = signal(true);
  readonly allGroups = () => true;
  readonly groupFilter = signal<(item: TestItem) => boolean>(this.allGroups);
  readonly groupFiltered = computed(() => this.groupFilter() !== this.allGroups);
  readonly urlPrefix = signal<string | null>(null);
  readonly selection = signal<ItemSelection<TestItem>>(new Map());
  readonly hovered = signal<TestItem | null>(null);
  readonly sortValue = (item: TestItem, column: string) => (column === 'group' ? item.group : builtInSortValue(item, column));
  readonly enableSelected = vi.fn();
  readonly disableSelected = vi.fn();
  readonly deleteSelected = vi.fn();
  readonly moveSelected = vi.fn();
  readonly edit = vi.fn();
  readonly view = vi.fn();
  readonly viewable = signal(false);
  readonly duplicate = vi.fn();

  onlyGroupA() {
    this.groupFilter.set(item => item.group === 'A');
  }
}

class ItemTableTester {
  readonly fixture = TestBed.createComponent(HostComponent);
  readonly host = this.fixture.componentInstance;
  readonly root = page.elementLocator(this.fixture.nativeElement);
  readonly search = this.root.getByRole('textbox', { name: 'Search' });
  readonly status = this.root.getByRole('combobox', { name: 'Status' });
  readonly rows = this.root.getByCss('tbody tr');
  readonly selectAll = this.root.getByRole('checkbox', { name: 'Select all the items shown' });
  readonly bulkActions = this.root.getByRole('toolbar', { name: 'Actions on the selected items' });
  readonly headers = this.root.getByCss('thead th');
  // the menu of a row is in the body, out of the table
  readonly menu = page.getByCss('.dropdown-menu.show');
  readonly filterCount = this.root.getByCss('.filter-count');
  readonly resetFilters = this.root.getByRole('button', { name: 'Reset filters' });

  row(name: string) {
    return this.rows.filter({ hasText: name });
  }

  sortBy(column: 'Status' | 'Name' | 'Created') {
    return this.root.getByCss('thead').getByRole('button', { name: column, exact: true });
  }

  async expectItems(...names: Array<string>) {
    await expect.element(this.rows).toHaveLength(names.length);
    expect(this.rows.elements().map(row => row.querySelectorAll('td')[2].textContent!.trim())).toEqual(names);
  }
}

describe('ItemTableComponent', () => {
  let tester: ItemTableTester;

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideI18nTesting(), provideCurrentUser(), provideRouter([])] });
    tester = new ItemTableTester();
  });

  test('should display the items with the columns of the page', async () => {
    await tester.expectItems('item b', 'item a', 'item c');
    await expect.element(tester.row('item a')).toMatchTextContent(/Disabled\s*item a\s*A/);
    await expect.element(tester.row('item a').getByCss('oi-audit-info')).toBeVisible();
    expect(tester.headers.elements().map(header => header.textContent!.trim())).toEqual(['', 'Status', 'Name', 'Group', 'Updated', '']);
  });

  test('should edit an item from its name or its edit button, when it cannot be viewed', async () => {
    await tester.row('item c').getByRole('button', { name: 'Edit item c' }).click();
    expect(tester.host.edit).toHaveBeenCalledExactlyOnceWith(tester.host.items()[2]);

    await tester.row('item b').getByRole('button', { name: 'item b', exact: true }).click();
    expect(tester.host.edit).toHaveBeenLastCalledWith(tester.host.items()[0]);
    await expect.element(tester.row('item b').getByRole('button', { name: 'View and test item b' })).not.toBeInTheDocument();

    // the rest of the row does not open it, nor selecting it
    await tester.row('item a').getByCss('.group-cell').click();
    await tester.row('item a').getByRole('checkbox').click();
    expect(tester.host.edit).toHaveBeenCalledTimes(2);
  });

  test('should view an item from its name or its menu, its row only showing the edit button', async () => {
    tester.host.viewable.set(true);
    const actions = tester.row('item c').getByCss('.oi-actions').getByRole('button');

    await expect.element(actions).toHaveLength(2);
    await expect.element(actions.nth(0)).toHaveAccessibleName('Edit item c');
    await actions.nth(1).click();
    await tester.menu.getByRole('button', { name: 'View and test' }).click();
    expect(tester.host.view).toHaveBeenCalledExactlyOnceWith(tester.host.items()[2]);

    await tester.row('item b').getByRole('button', { name: 'item b', exact: true }).click();
    expect(tester.host.view).toHaveBeenLastCalledWith(tester.host.items()[0]);
    expect(tester.host.edit).not.toHaveBeenCalled();
  });

  test('should list the other actions of an item in its menu', async () => {
    await tester.row('item a').getByRole('button', { name: 'Actions — item a' }).click();
    await tester.menu.getByRole('button', { name: 'Duplicate' }).click();

    expect(tester.host.duplicate).toHaveBeenCalledExactlyOnceWith(tester.host.items()[1]);
    // the menu is not the row: the item is not opened
    expect(tester.host.edit).not.toHaveBeenCalled();
  });

  test('should display the full name and the description of an item in a tooltip', async () => {
    const tooltip = page.getByRole('tooltip');

    // an item without description: its name only
    await tester.row('item b').getByText('item b', { exact: true }).hover();
    await expect.element(tooltip).toMatchTextContent(/^\s*item b\s*$/);

    await tester.row('item a').getByText('item a', { exact: true }).hover();
    await expect.element(tooltip).toMatchTextContent(/item a\s*The first item/);
    await expect.element(tooltip.getByText('item a', { exact: true })).toHaveClass('fw-bold');
  });

  test('should hide the dates', async () => {
    tester.host.showDates.set(false);

    await expect.element(tester.headers).toHaveLength(5);
    await expect.element(tester.root.getByRole('button', { name: 'Created' })).not.toBeInTheDocument();
  });

  test('should filter by name, status and the filter of the page', async () => {
    await tester.search.fill('item a');
    await tester.expectItems('item a');

    await tester.search.fill('');
    await tester.status.selectOptions('Enabled');
    await tester.expectItems('item b', 'item c');

    await tester.root.getByRole('button', { name: 'Only group A' }).click();
    await tester.expectItems('item c');

    await tester.search.fill('unknown');
    await expect.element(tester.root.getByText('No items match the search criteria')).toBeInTheDocument();
  });

  test('should tell how many items the filters show, and reset them', async () => {
    await expect.element(tester.filterCount).not.toBeInTheDocument();
    await tester.status.selectOptions('Enabled');
    await tester.root.getByRole('button', { name: 'Only group A' }).click();
    await expect.element(tester.filterCount).toHaveTextContent('1 of 3');

    await tester.resetFilters.click();

    await tester.expectItems('item b', 'item a', 'item c');
    await expect.element(tester.status).toHaveDisplayValue('All statuses');
    await expect.element(tester.filterCount).not.toBeInTheDocument();
    // the filter of the page is reset too
    expect(tester.host.groupFiltered()).toBe(false);
  });

  test('should tell when there is no item', async () => {
    tester.host.items.set([]);

    await expect.element(tester.root.getByText('No items has been defined on this connector yet')).toBeInTheDocument();
    await expect.element(tester.selectAll).not.toBeInTheDocument();
  });

  test.each([
    { column: 'Name', ascending: ['item a', 'item b', 'item c'], descending: ['item c', 'item b', 'item a'] },
    { column: 'Status', ascending: ['item a', 'item b', 'item c'], descending: ['item b', 'item c', 'item a'] }
  ] as const)('should sort by $column, then back to the original order', async ({ column, ascending, descending }) => {
    await tester.sortBy(column).click();
    await tester.expectItems(...ascending);
    await expect.element(tester.sortBy(column).getByCss('.fa-sort-up')).toBeInTheDocument();

    await tester.sortBy(column).click();
    await tester.expectItems(...descending);
    await expect.element(tester.sortBy(column).getByCss('.fa-sort-down')).toBeInTheDocument();

    await tester.sortBy(column).click();
    await tester.expectItems('item b', 'item a', 'item c');
  });

  test('should sort a column of the page', async () => {
    await tester.root.getByCss('.group-sort').click();

    await tester.expectItems('item a', 'item c', 'item b');
    await expect.element(tester.root.getByCss('.group-sort .fa-sort-up')).toBeInTheDocument();
  });

  test('should paginate, go back to the first page when filtering and stay on a valid page when items are removed', async () => {
    const items = Array.from({ length: 25 }, (_, index) => buildItem(`item ${String(index).padStart(2, '0')}`, true, 'A'));
    tester.host.items.set(items);
    await expect.element(tester.rows).toHaveLength(20);

    await tester.root.getByRole('link', { name: '2' }).click();
    await expect.element(tester.rows).toHaveLength(5);

    tester.host.items.set(items.slice(0, 22));
    await expect.element(tester.rows).toHaveLength(2);

    tester.host.items.set(items.slice(0, 10));
    await expect.element(tester.rows).toHaveLength(10);
    await expect.element(tester.row('item 00')).toBeInTheDocument();

    tester.host.items.set(items);
    await tester.root.getByRole('link', { name: '2' }).click();
    await tester.search.fill('item');
    await expect.element(tester.rows).toHaveLength(20);
  });

  test('should select items and run the actions on the selection', async () => {
    await expect.element(tester.bulkActions).not.toBeInTheDocument();

    await tester.row('item a').getByRole('checkbox').click();
    await expect.element(tester.bulkActions).toMatchTextContent(/^\s*1 selected/);
    await expect.element(tester.selectAll).toHaveProperty('indeterminate', true);
    expect([...tester.host.selection().keys()]).toEqual(['item a']);

    await tester.selectAll.click();
    expect([...tester.host.selection().keys()]).toEqual(['item a', 'item b', 'item c']);
    await expect.element(tester.selectAll).toBeChecked();
    await expect.element(tester.selectAll).toHaveProperty('indeterminate', false);

    await tester.bulkActions.getByRole('button', { name: 'Enable' }).click();
    await tester.bulkActions.getByRole('button', { name: 'Disable' }).click();
    await tester.bulkActions.getByRole('button', { name: 'Move' }).click();
    await tester.bulkActions.getByRole('button', { name: 'Delete' }).click();
    expect(tester.host.enableSelected).toHaveBeenCalledOnce();
    expect(tester.host.disableSelected).toHaveBeenCalledOnce();
    expect(tester.host.moveSelected).toHaveBeenCalledOnce();
    expect(tester.host.deleteSelected).toHaveBeenCalledOnce();

    // all the items shown are selected: the header check box unselects them
    await tester.selectAll.click();
    expect(tester.host.selection().size).toBe(0);
    await expect.element(tester.bulkActions).not.toBeInTheDocument();
  });

  test('should select the items the filters show, and clear the selection', async () => {
    await tester.root.getByRole('button', { name: 'Only group A' }).click();
    await tester.selectAll.click();
    expect([...tester.host.selection().keys()]).toEqual(['item a', 'item c']);

    await tester.bulkActions.getByRole('button', { name: 'Clear' }).click();

    expect(tester.host.selection().size).toBe(0);
    await expect.element(tester.selectAll).not.toBeChecked();
  });

  test('should reflect a selection cleared by the page', async () => {
    await tester.row('item a').getByRole('checkbox').click();
    await expect.element(tester.row('item a').getByRole('checkbox')).toBeChecked();

    tester.host.selection.set(new Map());

    await expect.element(tester.row('item a').getByRole('checkbox')).not.toBeChecked();
  });

  test('should emit the hovered item', async () => {
    await tester.row('item c').hover();

    expect(tester.host.hovered()).toEqual(tester.host.items()[2]);
  });

  describe('kept in the URL', () => {
    let router: Router;

    async function createTester(url: string): Promise<ItemTableTester> {
      router = TestBed.inject(Router);
      await router.navigateByUrl(url);
      tester.fixture.destroy();
      const urlTester = new ItemTableTester();
      urlTester.host.urlPrefix.set('items');
      return urlTester;
    }

    function queryParams() {
      return router.parseUrl(router.url).queryParams;
    }

    test('should show the search, the filter, the sort and the page of the URL', async () => {
      const urlTester = await createTester('/?itemsSearch=item&itemsStatus=enabled&itemsSort=name:desc&other=kept');

      await urlTester.expectItems('item c', 'item b');
      await expect.element(urlTester.search).toHaveValue('item');
      await expect.element(urlTester.status).toHaveValue('enabled');
      await expect.element(urlTester.sortBy('Name').getByCss('.fa-sort-down')).toBeInTheDocument();
      await expect.element(urlTester.filterCount).toHaveTextContent('2 of 3');
    });

    test('should ignore the invalid values of the URL', async () => {
      const urlTester = await createTester('/?itemsStatus=unknown&itemsSort=name:sideways&itemsPage=-1');

      await urlTester.expectItems('item b', 'item a', 'item c');
      await expect.element(urlTester.filterCount).not.toBeInTheDocument();
    });

    test('should keep the search, the filter and the sort in the URL, back to the first page', async () => {
      const urlTester = await createTester('/?itemsPage=1&other=kept');

      await urlTester.search.fill('item');
      await vi.waitFor(() => expect(queryParams()).toEqual({ itemsSearch: 'item', other: 'kept' }));

      await urlTester.status.selectOptions('Disabled');
      await vi.waitFor(() => expect(queryParams()).toEqual({ itemsSearch: 'item', itemsStatus: 'disabled', other: 'kept' }));
      await urlTester.expectItems('item a');

      await urlTester.sortBy('Status').click();
      await vi.waitFor(() =>
        expect(queryParams()).toEqual({ itemsSearch: 'item', itemsStatus: 'disabled', itemsSort: 'enabled:asc', other: 'kept' })
      );

      await urlTester.resetFilters.click();
      await vi.waitFor(() => expect(queryParams()).toEqual({ itemsSort: 'enabled:asc', other: 'kept' }));
      await expect.element(urlTester.search).toHaveValue('');
      await urlTester.expectItems('item a', 'item b', 'item c');
    });

    test('should keep the page in the URL', async () => {
      const urlTester = await createTester('/?itemsPage=1');
      const items = Array.from({ length: 25 }, (_, index) => buildItem(`item ${String(index).padStart(2, '0')}`, true, 'A'));
      urlTester.host.items.set(items);
      await expect.element(urlTester.rows).toHaveLength(5);

      await urlTester.root.getByRole('link', { name: '1' }).click();

      await vi.waitFor(() => expect(queryParams()).toEqual({}));
      await expect.element(urlTester.rows).toHaveLength(20);
    });

    test('should follow the URL when it changes', async () => {
      const urlTester = await createTester('/?itemsSearch=item a');
      await urlTester.expectItems('item a');

      await router.navigateByUrl('/?itemsSearch=item c');

      await expect.element(urlTester.search).toHaveValue('item c');
      await expect.element(urlTester.row('item c')).toBeInTheDocument();
      await urlTester.expectItems('item c');
    });
  });
});

import { Directive, input } from '@angular/core';

/** Context of the templates rendered for each item: the item itself. */
export interface ItemTableRowContext<T> {
  $implicit: T;
}

/** Context of the header template: the sort helpers, so that the page's columns can be sortable too. */
export interface ItemTableHeaderContext {
  /** The Font Awesome icon class of the sort state of the column */
  sortIcon: (column: string) => string;
  /** Cycles the sort of the column (ascending, descending, none) */
  toggleSort: (column: string) => void;
}

/**
 * Additional filters of the page, rendered after the name filter (e.g. a select). The page applies them through the
 * `extraFilter` input of the table.
 */
@Directive({ selector: 'ng-template[oiItemTableFilters]' })
export class ItemTableFiltersDirective {}

/** Additional header cells (`<th>`) of the page, rendered after the name column. */
@Directive({ selector: 'ng-template[oiItemTableHeaders]' })
export class ItemTableHeadersDirective {
  static ngTemplateContextGuard(_directive: ItemTableHeadersDirective, _context: unknown): _context is ItemTableHeaderContext {
    return true;
  }
}

/**
 * Additional cells (`<td>`) of the page for an item, rendered after the name column.
 * The items given to the directive type the template variable: `<ng-template [oiItemTableCells]="items" let-item>`.
 */
@Directive({ selector: 'ng-template[oiItemTableCells]' })
export class ItemTableCellsDirective<T> {
  readonly oiItemTableCells = input.required<ReadonlyArray<T>>();

  static ngTemplateContextGuard<T>(_directive: ItemTableCellsDirective<T>, _context: unknown): _context is ItemTableRowContext<T> {
    return true;
  }
}

/**
 * The actions of an item besides editing it (duplicate, audit, delete...): `ngbDropdownItem` buttons, listed in the menu
 * of the row. The row and its edit button emit `open`, so editing is not one of them.
 * The items given to the directive type the template variable: `<ng-template [oiItemTableMenu]="items" let-item>`.
 */
@Directive({ selector: 'ng-template[oiItemTableMenu]' })
export class ItemTableMenuDirective<T> {
  readonly oiItemTableMenu = input.required<ReadonlyArray<T>>();

  static ngTemplateContextGuard<T>(_directive: ItemTableMenuDirective<T>, _context: unknown): _context is ItemTableRowContext<T> {
    return true;
  }
}

/**
 * Additional actions on the selected items, rendered in the bar of the selection after enable/disable: small outline
 * buttons (`btn btn-sm btn-outline-secondary`).
 */
@Directive({ selector: 'ng-template[oiItemTableMassActions]' })
export class ItemTableMassActionsDirective {}

/** What to do when there is no item yet, rendered under the text telling so: small buttons, such as adding the first item */
@Directive({ selector: 'ng-template[oiItemTableEmpty]' })
export class ItemTableEmptyDirective {}

export const ITEM_TABLE_TEMPLATES = [
  ItemTableFiltersDirective,
  ItemTableHeadersDirective,
  ItemTableCellsDirective,
  ItemTableMenuDirective,
  ItemTableMassActionsDirective,
  ItemTableEmptyDirective
] as const;

import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { FormControl, ReactiveFormsModule } from '@angular/forms';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { FilterSummaryComponent } from '../filter-summary/filter-summary.component';

/** A chip of a filter: one of the values the elements of the list can be filtered on */
export interface FilterChip {
  value: string;
  /** The translation key of the chip, or its text when it is not translated (e.g. a key type) */
  label: string;
  translated: boolean;
}

/** A filter of the list, as a group of chips: the elements shown match one of the chips active (all when none is) */
export interface FilterGroup {
  name: string;
  /** The translation key of the label of the group */
  label: string;
  chips: ReadonlyArray<FilterChip>;
  /** The values of the chips active */
  active: ReadonlyArray<string>;
}

/** The chips of the given values, labelled by the translation keys made of the given prefix and the value */
export function translatedChips(values: ReadonlyArray<string>, labelPrefix: string): Array<FilterChip> {
  return values.map(value => ({ value, label: `${labelPrefix}${value}`, translated: true }));
}

/**
 * The search form at the top of a list: a search field, how many elements are shown when some are hidden, and the
 * filters as groups of chips (shown once the list has elements). The search and the filters are kept by the list, in
 * its URL.
 */
@Component({
  selector: 'oib-list-filters',
  templateUrl: './list-filters.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, FilterSummaryComponent]
})
export class ListFiltersComponent {
  readonly searchControl = input.required<FormControl<string>>();
  /** The translation key of the placeholder (and label) of the search field */
  readonly searchPlaceholder = input.required<string>();
  /** How many elements match the search and the filters */
  readonly shown = input.required<number>();
  /** How many elements there are */
  readonly total = input.required<number>();
  /** True when the search or a filter is active */
  readonly filtered = input.required<boolean>();
  readonly groups = input<ReadonlyArray<FilterGroup>>([]);

  readonly toggleFilter = output<{ group: string; value: string }>();
  readonly clearFilter = output<string>();
  readonly resetFilters = output();
}

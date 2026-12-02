import { ChangeDetectionStrategy, Component, computed, inject, input } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, ReactiveFormsModule } from '@angular/forms';

import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { merge } from 'rxjs';

import { FilterSummaryComponent } from '../../shared/filter-summary/filter-summary.component';
import { MultiSelectComponent } from '../../shared/form/multi-select/multi-select.component';
import { MultiSelectOptionDirective } from '../../shared/form/multi-select/multi-select-option.directive';
import { paramValue, UrlState } from '../../shared/url-state';
import { connectorFilterOf, ConnectorFilterParams, ConnectorFilterStatus, isFiltering, matchesFilter } from './connector-filter';

/**
 * The filter of the souths, or of the norths, of the data flow: a part of their name, their types and their status, kept in
 * the URL of the page (see UrlState, provided by the page)
 */
@Component({
  selector: 'oib-connector-filter',
  templateUrl: './connector-filter.component.html',
  styleUrl: './connector-filter.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    ReactiveFormsModule,
    TranslateDirective,
    TranslatePipe,
    MultiSelectComponent,
    MultiSelectOptionDirective,
    FilterSummaryComponent
  ]
})
export class ConnectorFilterComponent<T extends string> {
  private readonly urlState = inject(UrlState);
  private readonly translateService = inject(TranslateService);
  /** Changes once the translations are loaded (or changed), for the names of the types to be translated again */
  private readonly translations = toSignal(merge(this.translateService.onLangChange, this.translateService.onTranslationChange));

  readonly side = input.required<'south' | 'north'>();
  readonly params = input.required<ConnectorFilterParams<T>>();
  /** Every connector of the side, to offer their types and to tell how many the filter shows */
  readonly connectors = input.required<Array<{ name: string; type: T; enabled: boolean }>>();

  readonly form = new FormGroup({
    name: new FormControl('', { nonNullable: true }),
    types: new FormControl<Array<T>>([], { nonNullable: true }),
    status: new FormControl<ConnectorFilterStatus | null>(null)
  });

  private readonly filter = connectorFilterOf(this.urlState, this.params);
  readonly filtered = computed(() => isFiltering(this.filter()));
  readonly shown = computed(() => this.connectors().filter(connector => matchesFilter(connector, this.filter())).length);

  /**
   * The types of the connectors, and the ones filtered on, so that they can be unselected (e.g. from a link), in the order of
   * their names
   */
  readonly types = computed(() => {
    this.translations();
    return Array.from(new Set([...this.connectors().map(connector => connector.type), ...this.filter().types]))
      .map(type => ({ type, label: this.translateService.instant(`enums.oibus-${this.side()}-type.${type}`) as string }))
      .sort((a, b) => a.label.localeCompare(b.label));
  });

  constructor() {
    this.urlState.syncControl(() => this.params().name, this.form.controls.name, { debounce: 200 });
    this.urlState.syncControl(() => this.params().types, this.form.controls.types);
    this.urlState.syncControl(() => this.params().status, this.form.controls.status);
  }

  resetFilters() {
    const params = this.params();
    this.urlState.patch({ ...paramValue(params.name, ''), ...paramValue(params.types, []), ...paramValue(params.status, null) });
  }
}

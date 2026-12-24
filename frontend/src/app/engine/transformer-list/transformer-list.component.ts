import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { rxResource, toSignal } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder } from '@angular/forms';

import {
  NgbDropdown,
  NgbDropdownButtonItem,
  NgbDropdownItem,
  NgbDropdownMenu,
  NgbDropdownToggle,
  NgbTooltip
} from '@ng-bootstrap/ng-bootstrap';
import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';
import { firstValueFrom, map, switchMap, tap } from 'rxjs';

import { EngineSettingsDTO } from '@oibus/shared/api/engine.model';
import { CustomTransformerDTO, TransformerDTO } from '@oibus/shared/api/transformer.model';
import { createPageFromArray } from '@oibus/shared/common/types';
import { INPUT_TYPES, OUTPUT_TYPES } from '@oibus/shared/connector/transformer-manifest.model';
import { CUSTOM_TRANSFORMER_LANGUAGES, TransformerUsage } from '@oibus/shared/domain/transformer.model';

import { EngineService } from '../../services/engine.service';
import { TransformerService } from '../../services/transformer.service';
import { AuditHistoryModalComponent } from '../../shared/audit-history-modal/audit-history-modal.component';
import { AuditInfoComponent } from '../../shared/audit-info/audit-info.component';
import { ConfirmationService } from '../../shared/confirmation.service';
import { DocsUrlService } from '../../shared/docs-url.service';
import { EmptyStateComponent } from '../../shared/empty-state/empty-state.component';
import { FilterGroup, ListFiltersComponent, translatedChips } from '../../shared/list-filters/list-filters.component';
import { MenuFocusDirective } from '../../shared/menu-focus.directive';
import { Modal, ModalService } from '../../shared/modal.service';
import { NotificationService } from '../../shared/notification.service';
import { OiHelpComponent } from '../../shared/oi-help/oi-help.component';
import { OibusInputDataTypeEnumPipe } from '../../shared/oibus-input-data-type-enum.pipe';
import { OibusOutputDataTypeEnumPipe } from '../../shared/oibus-output-data-type-enum.pipe';
import { OIBusTransformerLanguageEnumPipe } from '../../shared/oibus-transformer-language-enum.pipe';
import { PaginationComponent } from '../../shared/pagination/pagination.component';
import { ResizableColumnsDirective } from '../../shared/resizable-columns.directive';
import { SkeletonComponent } from '../../shared/skeleton/skeleton.component';
import {
  listParam,
  nextSort,
  optionalParam,
  pageParam,
  paramValue,
  QueryParam,
  sortParam,
  textParam,
  toggled,
  UrlState
} from '../../shared/url-state';
import { groupUsages, Usage, usageLink } from '../../shared/usages/usage';
import { UsageSummaryComponent } from '../../shared/usages/usage-summary.component';
import { EditTransformationSettingsModalComponent } from './edit-transformation-settings-modal/edit-transformation-settings-modal.component';
import { EditTransformerModalComponent } from './edit-transformer-modal/edit-transformer-modal.component';
import { TransformerDetailModalComponent } from './transformer-detail-modal/transformer-detail-modal.component';

const SORT_FIELDS = ['name', 'updatedAt'] as const;
type TransformerSortField = (typeof SORT_FIELDS)[number];
const USAGE_FILTERS = ['used', 'unused'] as const;
const PAGE_SIZE = 20;

/** The search, the filters, the sort, the page and the transformer shown, kept in the URL */
const PARAMS = {
  search: textParam('search'),
  inputType: listParam('inputType', INPUT_TYPES),
  outputType: listParam('outputType', OUTPUT_TYPES),
  language: listParam('language', CUSTOM_TRANSFORMER_LANGUAGES),
  usage: listParam('usage', USAGE_FILTERS),
  sort: sortParam('sort', SORT_FIELDS, { field: 'name', direction: 'asc' }),
  page: pageParam('page'),
  transformer: optionalParam('transformer')
};
const FIRST_PAGE = paramValue(PARAMS.page, 0);

type FilterName = 'inputType' | 'outputType' | 'language' | 'usage';
const FILTERS: ReadonlyArray<FilterName> = ['inputType', 'outputType', 'language', 'usage'];

/** How the norths and history queries use a transformer */
function toUsage(usage: TransformerUsage): Usage {
  return {
    category: usage.type,
    name: usage.name,
    link: usageLink(usage.type, usage.id),
    details: [{ key: 'configuration.oibus.manifest.transformers.usage.transformations', params: { count: usage.count } }]
  };
}

@Component({
  selector: 'oi-transformer-list',
  imports: [
    MenuFocusDirective,
    ResizableColumnsDirective,
    TranslateDirective,
    OiHelpComponent,
    NgbTooltip,
    TranslatePipe,
    PaginationComponent,
    AuditInfoComponent,
    ListFiltersComponent,
    UsageSummaryComponent,
    SkeletonComponent,
    OibusInputDataTypeEnumPipe,
    OibusOutputDataTypeEnumPipe,
    OIBusTransformerLanguageEnumPipe,
    EmptyStateComponent,
    NgbDropdown,
    NgbDropdownToggle,
    NgbDropdownMenu,
    NgbDropdownItem,
    NgbDropdownButtonItem
  ],
  templateUrl: './transformer-list.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './transformer-list.component.scss',
  providers: [UrlState]
})
export class TransformerListComponent {
  private readonly confirmationService = inject(ConfirmationService);
  private readonly modalService = inject(ModalService);
  private readonly notificationService = inject(NotificationService);
  private readonly transformerService = inject(TransformerService);
  private readonly engineService = inject(EngineService);
  private readonly docsUrlService = inject(DocsUrlService);
  private readonly urlState = inject(UrlState);
  private readonly fb = inject(NonNullableFormBuilder);

  readonly helpUrl = this.docsUrlService.resolve('guide/data-flow/transformers#custom-transformers');
  readonly searchControl = this.fb.control('');

  /** The custom transformers, null while loaded; the service emits them again after each change */
  readonly allTransformers = toSignal(
    this.transformerService
      .list()
      .pipe(map(transformers => transformers.filter((transformer): transformer is CustomTransformerDTO => transformer.type === 'custom'))),
    { initialValue: null }
  );

  /** The engine settings, for the run limits of the custom transformers: kept while they are reloaded after an edition */
  private readonly engineSettingsResource = rxResource({ stream: () => this.engineService.getEngineSettings() });
  readonly engineSettings = computed(() => (this.engineSettingsResource.hasValue() ? this.engineSettingsResource.value() : undefined));

  /** What uses each transformer, by id: reloaded with the transformers (a deleted one is not used anymore) */
  private readonly usagesResource = rxResource({
    params: () => this.allTransformers() ?? undefined,
    stream: () => this.transformerService.listUsages().pipe(map(usages => groupUsages(usages, usage => usage.transformerId, toUsage)))
  });
  /** The usages, null while they are loaded (or when they could not be) */
  readonly usages = computed(() => (this.usagesResource.hasValue() ? this.usagesResource.value() : null));
  /** True when the usages could not be loaded */
  readonly usagesUnavailable = computed(() => this.usagesResource.status() === 'error');

  private readonly search = this.urlState.get(PARAMS.search);
  private readonly sort = this.urlState.get(PARAMS.sort);
  private readonly activeFilters = computed(
    () =>
      Object.fromEntries(FILTERS.map(filter => [filter, this.urlState.value(PARAMS[filter] as QueryParam<Array<string>>)])) as Record<
        FilterName,
        Array<string>
      >
  );

  /** The chips of each filter: the input and output types of the transformers (and the ones filtered on, from a link) */
  readonly filterGroups = computed<Array<FilterGroup>>(() => {
    const transformers = this.allTransformers() ?? [];
    const active = this.activeFilters();
    const present = <T extends string>(all: ReadonlyArray<T>, values: Array<string>, activeValues: Array<string>) =>
      all.filter(value => values.includes(value) || activeValues.includes(value));
    return [
      {
        name: 'inputType',
        label: 'configuration.oibus.manifest.transformers.edit-transformer-modal.input-type',
        chips: translatedChips(
          present(
            INPUT_TYPES,
            transformers.map(transformer => transformer.inputType),
            active.inputType
          ),
          'enums.oibus-input-data-type.'
        ),
        active: active.inputType
      },
      {
        name: 'outputType',
        label: 'configuration.oibus.manifest.transformers.edit-transformer-modal.output-type',
        chips: translatedChips(
          present(
            OUTPUT_TYPES,
            transformers.map(transformer => transformer.outputType),
            active.outputType
          ),
          'enums.oibus-output-data-type.'
        ),
        active: active.outputType
      },
      {
        name: 'language',
        label: 'configuration.oibus.manifest.transformers.edit-transformer-modal.language',
        chips: translatedChips(CUSTOM_TRANSFORMER_LANGUAGES, 'enums.oibus-transformer-language.'),
        active: active.language
      },
      { name: 'usage', label: 'usages.filter.title', chips: translatedChips(USAGE_FILTERS, 'usages.filter.'), active: active.usage }
    ];
  });

  /** True when the search or a filter hides transformers, once they are loaded */
  readonly filtered = computed(
    () => !!this.allTransformers() && (!!this.search() || Object.values(this.activeFilters()).some(v => v.length))
  );

  readonly filteredTransformers = computed(() => this.sortTransformers(this.filter(this.allTransformers() ?? [])));
  /** The displayed page, the last one when the page of the URL is beyond */
  readonly displayedTransformers = computed(() => {
    const transformers = this.filteredTransformers();
    const lastPage = Math.max(0, Math.ceil(transformers.length / PAGE_SIZE) - 1);
    return createPageFromArray(transformers, PAGE_SIZE, Math.min(this.urlState.value(PARAMS.page), lastPage));
  });

  constructor() {
    this.urlState.syncControl(PARAMS.search, this.searchControl, { debounce: 200, otherChanges: () => FIRST_PAGE });
    this.urlState.openLinked(PARAMS.transformer, this.allTransformers, transformer => this.showDetail(transformer));
  }

  /** The usages of a transformer, null while they are loaded */
  usagesOf(transformer: CustomTransformerDTO): Array<Usage> | null {
    return this.usages()?.get(transformer.id) ?? (this.usages() ? [] : null);
  }

  /**
   * Displays a transformer, and edits it if the user chooses to. Its usages follow the ones of the list: the modal can be
   * opened (e.g. from a link) before they are loaded.
   */
  showDetail(transformer: CustomTransformerDTO) {
    const modalRef = this.modalService.open(TransformerDetailModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare(
      transformer,
      computed(() => ({ usages: this.usagesOf(transformer), unavailable: this.usagesUnavailable() }))
    );
    modalRef.result.subscribe(() => this.editTransformer(transformer));
    this.urlState.showInUrl(PARAMS.transformer, transformer.id, modalRef.result);
  }

  editTransformer(transformer: CustomTransformerDTO) {
    const modalRef = this.openEditModal();
    modalRef.componentInstance.prepareForEdition(transformer);
    this.notifyWhenSaved(modalRef, 'updated');
  }

  addTransformer() {
    const modalRef = this.openEditModal();
    modalRef.componentInstance.prepareForCreation();
    this.notifyWhenSaved(modalRef, 'created');
  }

  private openEditModal(): Modal<EditTransformerModalComponent> {
    const modalRef = this.modalService.open(EditTransformerModalComponent, {
      size: 'xl',
      beforeDismiss: () => {
        const component: EditTransformerModalComponent = modalRef.componentInstance;
        const result = component.canDismiss();
        return typeof result === 'boolean' ? result : firstValueFrom(result);
      }
    });
    return modalRef;
  }

  /** The service reloads the list after a creation or an update */
  private notifyWhenSaved(modalRef: Modal<EditTransformerModalComponent>, mode: 'created' | 'updated') {
    modalRef.result.subscribe((transformer: TransformerDTO) =>
      this.notificationService.success(`configuration.oibus.manifest.transformers.${mode}`, {
        name: transformer.type === 'custom' ? transformer.name : transformer.functionName
      })
    );
  }

  showAudit(transformer: CustomTransformerDTO) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('transformer', transformer.id);
  }

  openTransformationSettingsModal(settings: EngineSettingsDTO) {
    const modal = this.modalService.open(EditTransformationSettingsModalComponent);
    modal.componentInstance.initialize(settings);
    modal.result.subscribe(() => this.engineSettingsResource.reload());
  }

  showTransformationSettingsAudit(settings: EngineSettingsDTO) {
    const modalRef = this.modalService.open(AuditHistoryModalComponent, { size: 'xl' });
    modalRef.componentInstance.prepare('engine_transformation', settings.id);
  }

  /** Deletes a transformer, after a confirmation warning when it is used (it is removed from the norths and history queries) */
  deleteTransformer(transformer: CustomTransformerDTO) {
    const used = (this.usagesOf(transformer)?.length ?? 1) > 0;
    this.confirmationService
      .confirm({
        messageKey: used
          ? 'configuration.oibus.manifest.transformers.confirm-deletion'
          : 'configuration.oibus.manifest.transformers.confirm-deletion-unused',
        danger: true,
        interpolateParams: { name: transformer.name }
      })
      .pipe(
        switchMap(() => this.transformerService.delete(transformer.id)),
        tap(() => this.notificationService.success('configuration.oibus.manifest.transformers.deleted', { name: transformer.name }))
      )
      .subscribe();
  }

  toggleFilter(name: string, value: string) {
    const param = PARAMS[name as FilterName] as QueryParam<Array<string>>;
    this.urlState.patch({ ...paramValue(param, toggled(this.activeFilters()[name as FilterName], value)), ...FIRST_PAGE });
  }

  clearFilter(name: string) {
    this.urlState.patch({ ...paramValue(PARAMS[name as FilterName] as QueryParam<Array<string>>, []), ...FIRST_PAGE });
  }

  /** Shows all the transformers: no search, no filter (the sort is kept) */
  resetFilters() {
    this.urlState.patch({
      ...paramValue(PARAMS.search, ''),
      ...Object.assign({}, ...FILTERS.map(name => paramValue(PARAMS[name] as QueryParam<Array<string>>, []))),
      ...FIRST_PAGE
    });
  }

  toggleSort(field: TransformerSortField) {
    this.urlState.patch({ ...paramValue(PARAMS.sort, nextSort(this.sort(), field)), ...FIRST_PAGE });
  }

  getSortIcon(field: TransformerSortField): string {
    const sort = this.sort();
    if (sort.field !== field) {
      return 'fa-sort';
    }
    return sort.direction === 'asc' ? 'fa-sort-up' : 'fa-sort-down';
  }

  changePage(pageNumber: number) {
    this.urlState.patch(paramValue(PARAMS.page, pageNumber));
  }

  private filter(transformers: Array<CustomTransformerDTO>): Array<CustomTransformerDTO> {
    const search = this.search().trim().toLowerCase();
    const filters = this.activeFilters();
    const usages = this.usages();
    return transformers.filter(
      transformer =>
        (!search || [transformer.name, transformer.description].some(text => text?.toLowerCase().includes(search))) &&
        (!filters.inputType.length || filters.inputType.includes(transformer.inputType)) &&
        (!filters.outputType.length || filters.outputType.includes(transformer.outputType)) &&
        (!filters.language.length || filters.language.includes(transformer.language)) &&
        // the usages unknown yet filter nothing
        (!filters.usage.length || !usages || filters.usage.includes(usages.get(transformer.id)?.length ? 'used' : 'unused'))
    );
  }

  private sortTransformers(transformers: Array<CustomTransformerDTO>): Array<CustomTransformerDTO> {
    const { field, direction } = this.sort();
    const factor = direction === 'asc' ? 1 : -1;
    return [...transformers].sort((a, b) =>
      field === 'name' ? a.name.localeCompare(b.name) * factor : (a.updatedAt ?? '').localeCompare(b.updatedAt ?? '') * factor
    );
  }
}

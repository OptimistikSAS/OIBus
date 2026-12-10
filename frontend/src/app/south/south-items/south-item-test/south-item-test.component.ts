import { NgTemplateOutlet } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  untracked,
  viewChild
} from '@angular/core';
import { rxResource, takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormControl, FormGroup, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DateTime } from 'luxon';
import { catchError, map, of, Subscription } from 'rxjs';

import { HistoryQueryItemCommandDTO } from '@oibus/shared/api/history-query.model';
import {
  SouthConnectorCommandDTO,
  SouthConnectorItemCommandDTO,
  SouthConnectorItemTestResult
} from '@oibus/shared/api/south-connector.model';
import { HistoryTransformerDTOWithOptions, TransformerDTO, TransformerDTOWithOptions } from '@oibus/shared/api/transformer.model';
import { SouthConnectorManifest } from '@oibus/shared/connector/south-manifest.model';
import { SouthConnectorItemTestingSettings } from '@oibus/shared/domain/south-connector.model';

import { HistoryQueryService } from '../../../services/history-query.service';
import { SouthConnectorService } from '../../../services/south-connector.service';
import { DateRange, DateRangeSelectorComponent } from '../../../shared/date-range-selector/date-range-selector.component';
import { getMessageFromHttpErrorResponse } from '../../../shared/error-interceptor.service';
import { addAttributeToForm, addEnablingConditions } from '../../../shared/form/dynamic-form.builder';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../../../shared/form/form-validation-directives';
import { OIBusObjectFormControlComponent } from '../../../shared/form/oibus-object-form-control/oibus-object-form-control.component';
import { ValErrorDelayDirective } from '../../../shared/form/val-error-delay.directive';
import {
  PipelineActionsDirective,
  TransformerTestResultComponent
} from '../../../shared/transformer-test-result/transformer-test-result.component';
import { TruncatedFileNoticeComponent } from '../../../shared/truncated-file-notice/truncated-file-notice.component';

/** A transformer available to run against the test item, with its configured (default) options. */
interface TransformerChoice {
  /** What the choice is selected by: the id of the transformer, or of the North sending the item through it */
  key: string;
  /** Its name in the list, the name of the transformer when not given */
  label?: string;
  transformer: TransformerDTO;
  options: Record<string, unknown>;
}

/** The transformer a south item is tested through: the one a North sends its data with, with its options */
export type ItemTestTransformer = Pick<TransformerDTOWithOptions, 'transformer' | 'options'>;

/** A transformer to choose to test a south item through: the one of a North, named after it */
export interface ItemTestTransformerChoice {
  key: string;
  label: string;
  transformer: ItemTestTransformer;
}

type TestingSettingsForm = FormGroup<{
  history?: FormGroup<{ dateRange: FormControl<DateRange | null> }>;
  transformerId: FormControl<string | null>;
  options: FormGroup;
}>;

/**
 * Test panel for a South/History item: the item is run, and its raw result shown, then the output of a transformer when
 * there is one. A south item is tested through the transformer given with its options (the one a North sends its data with,
 * shown and edited by the caller) or one of the transformers given to choose from (the ones of the Norths it is sent to,
 * with their options as set there), raw without one; a history item through one of the transformers of the history query,
 * picked in the panel, whose options can be tweaked for the test.
 */
@Component({
  selector: 'oi-south-item-test',
  templateUrl: './south-item-test.component.html',
  styleUrl: './south-item-test.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    NgTemplateOutlet,
    ReactiveFormsModule,
    OI_FORM_VALIDATION_DIRECTIVES,
    TranslateDirective,
    DateRangeSelectorComponent,
    ValErrorDelayDirective,
    TranslatePipe,
    OIBusObjectFormControlComponent,
    TransformerTestResultComponent,
    PipelineActionsDirective,
    TruncatedFileNoticeComponent
  ]
})
class SouthItemTestComponent {
  private readonly translate = inject(TranslateService);
  private readonly southConnectorService = inject(SouthConnectorService);
  private readonly historyQueryService = inject(HistoryQueryService);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly destroyRef = inject(DestroyRef);

  readonly dateRangeSelector = viewChild<DateRangeSelectorComponent>('dateRangeSelector');

  /** What kind of item is being tested */
  readonly type = input.required<'south' | 'history-south'>();
  /** Either southId or historyId (or 'create') */
  readonly entityId = input.required<string>();
  readonly fromSouth = input<string | null>(null);
  /** The item tested: as edited, or as saved */
  readonly item = input.required<Pick<SouthConnectorItemCommandDTO | HistoryQueryItemCommandDTO, 'name' | 'settings'>>();
  /** The connector of the item: as edited, or as saved */
  readonly connectorCommand = input.required<Pick<SouthConnectorCommandDTO, 'type' | 'settings'>>();
  readonly manifest = input.required<SouthConnectorManifest>();
  /**
   * History context only. When the history query's transformers are still being edited in memory
   * (create mode, or edit mode before the whole form is saved), the caller passes the current
   * in-memory list here so it's used instead of fetching the last-saved state from the API.
   */
  readonly inMemoryTransformers = input<Array<HistoryTransformerDTOWithOptions> | null>(null);
  /** South context only: the transformer the item is tested through, raw when null */
  readonly transformer = input<ItemTestTransformer | null>(null);
  /** South context only: the transformers to choose from to test the item through, raw by default, with their options */
  readonly transformers = input<Array<ItemTestTransformerChoice>>([]);
  /** South context only: the key of the transformer chosen among the ones given, `null` for the raw data */
  readonly transformerChosen = output<string | null>();
  /** False when the caller titles the test itself */
  readonly showTitle = input(true);

  private testSubscription: Subscription | null = null;

  readonly isTestRunning = signal(false);
  readonly infoMessage = signal<string | null>(this.translate.instant('south.test-item.status-message.initial'));
  readonly errorMessage = signal<string | null>(null);

  readonly supportsHistorySettings = computed(() => this.manifest().modes.history);
  readonly isHistory = computed(() => this.type() === 'history-south');
  /** Whether the transformer is picked in the panel: the one of a history item, or one of the ones given for a south item */
  readonly canChooseTransformer = computed(() => this.isHistory() || this.transformers().length > 0);
  /** Whether the transformer is one of the ones given, tested with its options as given: they are set by the caller */
  private readonly choosingGivenTransformer = computed(() => !this.isHistory() && this.transformers().length > 0);

  /**
   * The last saved transformers of the history query (history context only). While the history query's transformers are
   * still being edited in memory (create mode, or edit mode before the whole form is saved), the live list is used
   * instead: a fetch would either 404 (create) or return stale data (edit).
   */
  private readonly historyTransformersResource = rxResource({
    params: () => (this.isHistory() && !this.inMemoryTransformers() && this.entityId() !== 'create' ? this.entityId() : undefined),
    stream: ({ params }) =>
      this.historyQueryService.findById(params).pipe(
        map(historyQuery => historyQuery.northTransformers),
        catchError(() => of([]))
      )
  });

  /** The transformer given (south) or the transformers of the history query applying to the item (history). */
  readonly transformerChoices = linkedSignal<Array<TransformerChoice>>(() => {
    if (!this.isHistory()) {
      const choices = this.transformers();
      if (choices.length > 0) {
        return choices.map(choice => ({
          key: choice.key,
          label: choice.label,
          transformer: choice.transformer.transformer,
          options: choice.transformer.options
        }));
      }
      const transformer = this.transformer();
      return transformer ? toTransformerChoices([transformer]) : [];
    }
    const historyTransformers =
      this.inMemoryTransformers() ?? (this.historyTransformersResource.hasValue() ? this.historyTransformersResource.value() : []);
    const itemName = this.item().name;
    return toTransformerChoices(historyTransformers.filter(t => t.items.length === 0 || t.items.some(item => item.name === itemName)));
  });
  /** The transformer currently selected, with its options */
  private readonly selectedChoice = computed(() => {
    const key = this.formValue()?.transformerId ?? null;
    return key === null ? null : (this.transformerChoices().find(choice => choice.key === key) ?? null);
  });
  /** The transformer currently selected (drives the options form + pipeline display). */
  readonly selectedTransformer = computed(() => this.selectedChoice()?.transformer ?? null);

  /** Latest test result (raw + optional transformed) feeding the pipeline view. */
  readonly testResult = signal<SouthConnectorItemTestResult | null>(null);
  /** What the latest test ran on: see `testedInput` */
  private readonly lastTestedInput = signal<string | null>(null);

  /** User-toggled: collapses the settings form into a summary chip to leave room for the result. */
  readonly settingsCollapsed = signal(false);

  /** Transformer options default to a read-only summary; the edit icon reveals the editable form. */
  readonly optionsEditMode = signal(false);

  readonly form = signal<TestingSettingsForm | null>(null);
  /** The value of the form, kept in sync by initForm(). */
  private readonly formValue = signal<{ transformerId: string | null; options: Record<string, unknown> } | null>(null);

  /** Options currently entered for the test. */
  readonly currentOptions = computed(() =>
    this.choosingGivenTransformer() ? (this.selectedChoice()?.options ?? {}) : (this.formValue()?.options ?? {})
  );

  /** Current options, flattened for the read-only summary shown when not editing. */
  readonly currentOptionEntries = computed(() =>
    Object.entries(this.currentOptions()).map(([key, value]) => ({
      key,
      value: value !== null && typeof value === 'object' ? JSON.stringify(value) : String(value)
    }))
  );

  /**
   * What a test runs on: the item and its connector, and the transformer with its options. The date range is left out: a
   * relative one (e.g. the last 10 minutes) moves on by itself.
   */
  private readonly testedInput = computed(() =>
    JSON.stringify({
      name: this.item().name,
      settings: this.item().settings,
      connectorSettings: this.connectorCommand().settings,
      transformerId: this.formValue()?.transformerId ?? null,
      options: this.currentOptions()
    })
  );
  /** The latest test result no longer matches what a test would run on: the item, or the test settings, changed since */
  readonly resultOutdated = computed(() => !!this.testResult() && this.lastTestedInput() !== this.testedInput());

  /** One-line recap of the current settings, shown on the collapsed summary chip. */
  readonly settingsSummary = computed(() => {
    // the date range selector state is not a signal, but it is pushed into the form value whenever it changes
    this.formValue();
    const parts: Array<string> = [];

    if (this.supportsHistorySettings()) {
      parts.push(this.dateRangeSelector()?.getSummaryLabel() ?? '');
    }
    const selectedTransformer = this.selectedTransformer();
    parts.push(
      selectedTransformer ? this.transformerLabel(selectedTransformer) : this.translate.instant('south.test-item.transformer-raw')
    );
    return parts.join(' · ');
  });

  constructor() {
    effect(() => this.manifest() && this.initForm());
    // A south item is tested through the transformer given, from the start and each time it changes
    effect(() => {
      const form = this.form();
      if (!form || this.canChooseTransformer()) {
        return;
      }
      const transformerId = this.transformer()?.transformer.id ?? null;
      untracked(() => form.controls.transformerId.setValue(transformerId));
    });
    // A transformer picked is tested through until it is no longer one to choose (e.g. the North no longer sends the item)
    effect(() => {
      const form = this.form();
      const choices = this.transformerChoices();
      if (!form || !this.canChooseTransformer()) {
        return;
      }
      untracked(() => {
        const key = form.controls.transformerId.value;
        if (key !== null && !choices.some(choice => choice.key === key)) {
          form.controls.transformerId.setValue(null);
        }
      });
    });
  }

  private transformerLabel(transformer: TransformerDTO): string {
    return transformer.type === 'standard'
      ? this.translate.instant('configuration.oibus.manifest.transformers.standard.' + transformer.functionName)
      : transformer.name;
  }

  private initForm() {
    this.settingsCollapsed.set(false);
    const form: TestingSettingsForm = this.fb.group({
      transformerId: this.fb.control<string | null>(null),
      options: this.fb.group({})
    });

    if (this.supportsHistorySettings()) {
      // No initial value here: <oi-date-range-selector> seeds itself from its `defaultRange`
      // input (last 10 minutes) and pushes the computed value up as soon as it initializes.
      form.addControl('history', this.fb.group({ dateRange: this.fb.control<DateRange | null>(null, Validators.required) }));
    }

    form.controls.transformerId.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(transformerId => {
      this.onTransformerChange(transformerId);
      if (this.choosingGivenTransformer()) {
        this.transformerChosen.emit(transformerId);
      }
    });
    form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => this.updateFormValue(form));
    this.updateFormValue(form);
    this.form.set(form);
  }

  private updateFormValue(form: TestingSettingsForm) {
    this.formValue.set({
      transformerId: form.controls.transformerId.value,
      options: form.controls.options.value as Record<string, unknown>
    });
  }

  private onTransformerChange(key: string | null) {
    const choice = this.transformerChoices().find(c => c.key === key) ?? null;
    this.optionsEditMode.set(false);
    // Rebuild the (editable, test-only) options form from the transformer's manifest, pre-filled
    // with the configured options.
    const optionsForm = this.fb.group({});
    if (choice) {
      for (const attribute of choice.transformer.manifest.attributes) {
        addAttributeToForm(this.fb, optionsForm, attribute);
      }
      addEnablingConditions(optionsForm, choice.transformer.manifest.enablingConditions);
      optionsForm.patchValue(choice.options);
    }
    this.form()?.setControl('options', optionsForm);
  }

  private get testingSettings(): SouthConnectorItemTestingSettings {
    const form = this.form();
    const key = form?.controls.transformerId.value ?? null;
    const choice = key ? (this.transformerChoices().find(c => c.key === key) ?? null) : null;
    const transformer = choice ? { transformerId: choice.transformer.id, options: this.currentOptions() } : undefined;

    if (this.supportsHistorySettings() && form?.controls.history) {
      // The date-range selector always pushes a computed value up on init, so the form control
      // is only ever null in the instant before that happens; fall back to "last 10 minutes" just
      // in case a test is somehow triggered in that window.
      const fallbackRange: DateRange = {
        startTime: DateTime.now().minus({ minutes: 10 }).toUTC().toISO()!,
        endTime: DateTime.now().toUTC().toISO()!
      };
      const liveRange = this.dateRangeSelector()?.currentDateRange() ?? form.controls.history.controls.dateRange.value ?? fallbackRange;
      return { history: { startTime: liveRange.startTime, endTime: liveRange.endTime }, transformer };
    }
    return { history: undefined, transformer };
  }

  testItem() {
    if (!this.form()?.valid) {
      return;
    }
    this.errorMessage.set(null);
    this.infoMessage.set(null);
    this.isTestRunning.set(true);
    this.optionsEditMode.set(false);
    this.lastTestedInput.set(this.testedInput());

    const request = this.isHistory()
      ? this.historyQueryService.testItem(
          this.entityId(),
          this.fromSouth(),
          this.connectorCommand().type,
          this.item().name,
          this.connectorCommand().settings,
          this.item().settings,
          this.testingSettings
        )
      : this.southConnectorService.testItem(
          this.entityId(),
          this.connectorCommand().type,
          this.item().name,
          this.connectorCommand().settings,
          this.item().settings,
          this.testingSettings
        );

    this.testSubscription = request
      .pipe(
        catchError((errorResponse: HttpErrorResponse) => {
          this.finishTest();
          this.errorMessage.set(getMessageFromHttpErrorResponse(errorResponse));
          this.testResult.set(null);
          return of(null);
        })
      )
      .subscribe(result => {
        this.finishTest();
        if (result) {
          this.testResult.set(result);
        }
      });
  }

  cancelTesting() {
    this.testSubscription?.unsubscribe();
    this.finishTest();
    // the message replaces the previous result, which held the run button: drop it so that the button shows on its own
    this.testResult.set(null);
    this.infoMessage.set(this.translate.instant('south.test-item.status-message.cancel'));
  }

  private finishTest() {
    this.isTestRunning.set(false);
    this.testSubscription = null;
  }
}

function toTransformerChoices(transformers: Array<ItemTestTransformer | HistoryTransformerDTOWithOptions>): Array<TransformerChoice> {
  return transformers.map(t => ({ key: t.transformer.id, transformer: t.transformer, options: t.options }));
}

export default SouthItemTestComponent;

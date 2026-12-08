import { AfterViewInit, ChangeDetectionStrategy, Component, forwardRef, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { ControlValueAccessor, NG_VALUE_ACCESSOR, NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';

import { TranslateDirective, TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DateTime } from 'luxon';
import { ValidationErrorsComponent } from 'ngx-valdemort';

import { Instant } from '@oibus/shared/common/types';

import { DatetimepickerComponent } from '../datetimepicker/datetimepicker.component';
import { RequiredFieldDirective } from '../form/required-field.directive';
import { dateTimeRangeValidatorBuilder } from '../form/validators';

export interface DateRange {
  startTime: Instant;
  endTime: Instant;
}

export interface PredefinedRange {
  key: string;
  translationKey: string;
  calculate: () => DateRange;
}

@Component({
  selector: 'oi-date-range-selector',
  templateUrl: './date-range-selector.component.html',
  styleUrl: './date-range-selector.component.scss',
  imports: [
    TranslateDirective,
    TranslatePipe,
    DatetimepickerComponent,
    ValidationErrorsComponent,
    ReactiveFormsModule,
    RequiredFieldDirective
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  providers: [
    {
      provide: NG_VALUE_ACCESSOR,
      useExisting: forwardRef(() => DateRangeSelectorComponent),
      multi: true
    }
  ]
})
export class DateRangeSelectorComponent implements AfterViewInit, ControlValueAccessor {
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly translate = inject(TranslateService);

  readonly startLabel = input('history-query.query-time-range.start');
  readonly endLabel = input('history-query.query-time-range.end');
  readonly defaultRange = input('last-day');

  readonly predefinedRanges: ReadonlyArray<PredefinedRange> = [
    {
      key: 'last-minute',
      translationKey: 'date-range.last-minute',
      calculate: () => this.calculateRange({ minutes: 1 })
    },
    {
      key: 'last-10-minutes',
      translationKey: 'date-range.last-10-minutes',
      calculate: () => this.calculateRange({ minutes: 10 })
    },
    {
      key: 'last-hour',
      translationKey: 'date-range.last-hour',
      calculate: () => this.calculateRange({ hours: 1 })
    },
    {
      key: 'last-day',
      translationKey: 'date-range.last-day',
      calculate: () => this.calculateRange({ days: 1 })
    }
  ];

  readonly internalForm = this.fb.group({
    rangeType: [this.defaultRange() as string, Validators.required],
    startTime: [DateTime.now().minus({ days: 1 }).toUTC().toISO()!, [dateTimeRangeValidatorBuilder('start')]],
    endTime: [DateTime.now().toUTC().toISO()!, [dateTimeRangeValidatorBuilder('end')]]
  });

  /**
   * The selected range type, displayed by the template. The range type control is also written without event
   * (default range, value written by the parent form), so it is mirrored in a signal.
   */
  readonly rangeType = signal(this.internalForm.controls.rangeType.value);

  // ControlValueAccessor implementation
  private onChange: (value: DateRange) => void = () => {};
  private onTouched: () => void = () => {};

  // Set once a real value is written (e.g. re-opening a modal on a saved range). Guards the
  // ngOnInit default below, which would otherwise clobber that value with `defaultRange`.
  private hasExternalValue = false;

  constructor() {
    this.setupFormValidation();
    this.watchFormChanges();
  }

  ngAfterViewInit() {
    if (this.hasExternalValue) {
      return;
    }
    // `defaultRange` is only reliably set by Angular once inputs are bound, which happens after
    // this class's field initializers run — so `internalForm` cannot read it directly at
    // construction time. Apply it here instead, and push the resulting computed range up to the
    // parent control so it starts valid (e.g. "last 10 minutes") instead of unset. This has to wait
    // until ngAfterViewInit: writeValue()/registerOnChange() (called by the host FormControlName)
    // only run after this component's own ngOnInit, so `onChange` isn't wired up yet in ngOnInit.
    this.internalForm.controls.rangeType.setValue(this.defaultRange(), { emitEvent: false });
    this.rangeType.set(this.defaultRange());
    this.emitValue();
  }

  writeValue(value: DateRange | null): void {
    if (value) {
      this.hasExternalValue = true;
      this.internalForm.patchValue(
        {
          rangeType: 'custom',
          startTime: value.startTime,
          endTime: value.endTime
        },
        { emitEvent: false }
      );
      this.rangeType.set('custom');
    }
  }

  registerOnChange(fn: (value: DateRange) => void): void {
    this.onChange = fn;
  }

  registerOnTouched(fn: () => void): void {
    this.onTouched = fn;
  }

  setDisabledState(isDisabled: boolean): void {
    if (isDisabled) {
      this.internalForm.disable();
    } else {
      this.internalForm.enable();
    }
  }

  /**
   * Returns the effective date range at the moment of the call.
   * For predefined ranges (e.g. "last 10 minutes") the calculation is
   * always performed fresh, so callers always receive up-to-date values
   * regardless of when the user changed the dropdown.
   */
  currentDateRange(): DateRange | null {
    const rangeType = this.internalForm.controls.rangeType.value;

    if (rangeType === 'custom') {
      const startTime = this.internalForm.controls.startTime.value;
      const endTime = this.internalForm.controls.endTime.value;
      return startTime && endTime ? { startTime, endTime } : null;
    }

    const range = this.predefinedRanges.find(r => r.key === rangeType);
    return range ? range.calculate() : null;
  }

  getCurrentRangeDescription(): string {
    const rangeType = this.internalForm.controls.rangeType.value;
    if (rangeType === 'custom') {
      return this.getCustomRangeDescription();
    }

    const range = this.predefinedRanges.find(r => r.key === rangeType);
    if (range) {
      const calculated = range.calculate();
      return this.formatDateRange(calculated);
    }
    return '';
  }

  /** Compact one-line label for the current range, suited for a collapsed settings chip: the
   *  predefined range's name (e.g. "Last 10 minutes"), or the formatted custom range. */
  getSummaryLabel(): string {
    const rangeType = this.internalForm.controls.rangeType.value;
    if (rangeType !== 'custom') {
      const predefined = this.predefinedRanges.find(r => r.key === rangeType);
      if (predefined) {
        return this.translate.instant(predefined.translationKey);
      }
    }
    return this.getCurrentRangeDescription();
  }

  private calculateRange(duration: Record<string, number>): DateRange {
    const now = DateTime.now().toUTC();
    return {
      startTime: now.minus(duration).toISO()!,
      endTime: now.toISO()!
    };
  }

  private setupFormValidation(): void {
    // Setup cross-validation for custom date inputs
    this.internalForm.controls.startTime.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.internalForm.controls.endTime.updateValueAndValidity({
        emitEvent: false
      });
    });

    this.internalForm.controls.endTime.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.internalForm.controls.startTime.updateValueAndValidity({
        emitEvent: false
      });
    });
  }

  private watchFormChanges(): void {
    this.internalForm.valueChanges.pipe(takeUntilDestroyed()).subscribe(() => {
      this.rangeType.set(this.internalForm.controls.rangeType.value);
      this.emitValue();
    });
  }

  private getCustomRangeDescription(): string {
    const startTime = this.internalForm.controls.startTime.value;
    const endTime = this.internalForm.controls.endTime.value;

    if (startTime && endTime) {
      return this.formatDateRange({ startTime, endTime });
    }
    return '';
  }

  private formatDateRange(range: DateRange): string {
    const start = DateTime.fromISO(range.startTime).toLocaleString(DateTime.DATETIME_SHORT);
    const end = DateTime.fromISO(range.endTime).toLocaleString(DateTime.DATETIME_SHORT);
    return `${start} - ${end}`;
  }

  // Re-entrancy guard: patchValue (called below for predefined ranges) triggers
  // writeValue on the still-mounted DatetimepickerComponent children, whose
  // internal combineLatest fires onChange, which updates the parent form and
  // re-enters emitValue. The guard absorbs that recursive call harmlessly.
  private _emittingValue = false;

  private emitValue(): void {
    if (this._emittingValue) return;
    this._emittingValue = true;
    try {
      const formValue = this.internalForm.value;
      let dateRange: DateRange;

      if (formValue.rangeType === 'custom') {
        dateRange = {
          startTime: formValue.startTime!,
          endTime: formValue.endTime!
        };
      } else {
        const range = this.predefinedRanges.find(r => r.key === formValue.rangeType);
        if (range) {
          dateRange = range.calculate();
          // Sync the internal controls so the UI and cross-validators reflect the
          // calculated values. patchValue updates controls sequentially, so
          // startTime's validator may see a transient badStartDateRange while endTime
          // still holds the old custom date — updateValueAndValidity corrects that.
          this.internalForm.patchValue(
            {
              startTime: dateRange.startTime,
              endTime: dateRange.endTime
            },
            { emitEvent: false }
          );
          this.internalForm.controls.startTime.updateValueAndValidity({ emitEvent: false });
          this.internalForm.controls.endTime.updateValueAndValidity({ emitEvent: false });
        } else {
          return;
        }
      }

      if (this.internalForm.valid) {
        this.onChange(dateRange);
        this.onTouched();
      }
    } finally {
      this._emittingValue = false;
    }
  }
}

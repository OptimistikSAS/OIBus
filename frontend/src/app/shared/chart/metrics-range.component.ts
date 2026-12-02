import { ChangeDetectionStrategy, Component, effect, inject, input, model, signal } from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule } from '@angular/forms';

import { TranslateDirective, TranslatePipe } from '@ngx-translate/core';

import { Instant } from '@oibus/shared/common/types';

import { DatetimepickerComponent } from '../datetimepicker/datetimepicker.component';
import { OI_FORM_VALIDATION_DIRECTIVES } from '../form/form-validation-directives';
import { ascendingDates } from '../form/validators';
import { METRICS_RANGE_PRESET_KEYS, MetricsRange, MetricsRangePreset, resolveMetricsRange } from './metrics-range';

/**
 * Chooses the time range of the metrics history: one ending now (applied as soon as chosen), or a custom one. The
 * refresh button reads the range again, up to now.
 */
@Component({
  selector: 'oib-metrics-range',
  template: `
    <form class="d-flex flex-wrap align-items-center gap-3" [formGroup]="form" (ngSubmit)="apply()">
      <div class="d-flex align-items-center gap-2">
        <label [for]="id() + '-preset'" class="col-form-label text-nowrap" translate="chart.range.label"></label>
        <select class="form-select" [id]="id() + '-preset'" formControlName="preset" (change)="presetChanged()">
          @for (preset of presets; track preset) {
            <option [value]="preset">{{ 'chart.range.' + preset | translate }}</option>
          }
        </select>
      </div>
      @if (custom()) {
        <div class="d-flex align-items-center gap-2">
          <label [for]="id() + '-start'" class="col-form-label text-nowrap" translate="chart.range.start"></label>
          <oib-datetimepicker formControlName="start" [id]="id() + '-start'" />
        </div>
        <div class="d-flex align-items-center gap-2">
          <label [for]="id() + '-end'" class="col-form-label text-nowrap" translate="chart.range.end"></label>
          <div>
            <oib-datetimepicker formControlName="end" [id]="id() + '-end'" />
            <val-errors [control]="form" />
          </div>
        </div>
      }
      <button type="submit" class="btn btn-secondary" [disabled]="loading()">
        @if (loading()) {
          <span class="fa-solid fa-spin fa-spinner me-1" aria-hidden="true"></span>
        } @else {
          <span class="fa-solid fa-rotate-right me-1" aria-hidden="true"></span>
        }
        <span translate="chart.range.refresh"></span>
      </button>
    </form>
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [ReactiveFormsModule, TranslateDirective, TranslatePipe, DatetimepickerComponent, OI_FORM_VALIDATION_DIRECTIVES]
})
export class MetricsRangeComponent {
  private readonly fb = inject(NonNullableFormBuilder);

  /** The range shown, set when one is applied (`rangeChange`) */
  readonly range = model.required<MetricsRange>();
  readonly loading = input(false);
  /** Prefix of the ids of the inputs, distinct when several selectors are on a page */
  readonly id = input('metrics-range');

  readonly presets = METRICS_RANGE_PRESET_KEYS.concat('custom');
  readonly form = this.fb.group(
    {
      preset: 'last-day' as MetricsRangePreset,
      start: null as Instant | null,
      end: null as Instant | null
    },
    { validators: [ascendingDates] }
  );
  readonly custom = signal(false);

  constructor() {
    effect(() => {
      const range = this.range();
      this.form.setValue({ preset: range.preset, start: range.start, end: range.end });
      this.custom.set(range.preset === 'custom');
    });
  }

  presetChanged(): void {
    const preset = this.form.controls.preset.value;
    this.custom.set(preset === 'custom');
    if (preset !== 'custom') {
      this.apply();
    } else if (!this.form.controls.start.value) {
      // a custom range starts from the range shown
      this.form.patchValue(resolveMetricsRange(this.range()));
    }
  }

  apply(): void {
    if (!this.form.valid) {
      return;
    }
    const { preset, start, end } = this.form.getRawValue();
    this.range.set(preset === 'custom' ? { preset, start, end } : { preset, start: null, end: null });
  }
}

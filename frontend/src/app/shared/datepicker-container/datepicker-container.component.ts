import { ChangeDetectionStrategy, Component, contentChild, ElementRef, viewChild } from '@angular/core';

import { NgbInputDatepicker, NgbTooltip } from '@ng-bootstrap/ng-bootstrap';
import { TranslatePipe } from '@ngx-translate/core';

/**
 * Component used to simplify the markup of a datepicker in a popup. It wraps the input which has the
 * ngbDatepicker directive, and prepends the toggle button to it.
 * Its model is an ISO-formatted Local Date string representing the date, such as 2019-10-02
 *
 * Example usage:
 *
 * <oi-datepicker-container class="col-sm-9">
 *   <input class="form-control" formControlName="date" ngbDatepicker />
 * </oi-datepicker-container>
 */
@Component({
  selector: 'oi-datepicker-container',
  templateUrl: './datepicker-container.component.html',
  styleUrl: './datepicker-container.component.scss',
  host: {
    class: 'input-group'
  },
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [NgbTooltip, TranslatePipe]
})
export class DatepickerContainerComponent {
  readonly datePicker = contentChild.required(NgbInputDatepicker);
  readonly toggleButton = viewChild.required<ElementRef<HTMLButtonElement>>('toggleButton');

  toggle() {
    this.datePicker().toggle();
  }
}

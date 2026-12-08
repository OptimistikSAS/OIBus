/* eslint-disable @angular-eslint/directive-selector */
import { Directive, ElementRef, inject } from '@angular/core';
import { NgControl, Validators } from '@angular/forms';

/**
 * Flags a field that must be filled (its control has the required validator, and is enabled) with the class `oi-required`, and
 * `aria-required` on a native field: the global styles add an asterisk to its label. A checkbox or a radio button always has a
 * value, so it is never flagged.
 */
@Directive({
  selector: '[formControlName],[formControl]',
  host: {
    '[class.oi-required]': 'required',
    '[attr.aria-required]': 'ariaRequired'
  }
})
export class RequiredFieldDirective {
  private readonly ngControl = inject(NgControl, { self: true });
  private readonly element: HTMLElement = inject(ElementRef).nativeElement;

  get required(): boolean {
    const control = this.ngControl.control;
    if (!control || control.disabled || !control.hasValidator(Validators.required)) {
      return false;
    }
    return !(this.element instanceof HTMLInputElement && (this.element.type === 'checkbox' || this.element.type === 'radio'));
  }

  get ariaRequired(): 'true' | null {
    const nativeField =
      this.element instanceof HTMLInputElement || this.element instanceof HTMLSelectElement || this.element instanceof HTMLTextAreaElement;
    return nativeField && this.required ? 'true' : null;
  }
}

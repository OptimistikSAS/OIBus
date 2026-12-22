import { Directive, ElementRef, inject, input } from '@angular/core';

/**
 * Makes a button unavailable while it waits for something the user can do (a selection, a field, a file without errors): it
 * looks unavailable and does nothing, but unlike a disabled button it can still be focused and hovered, so that its tooltip
 * tells what it waits for.
 *
 * ```
 * <button type="button" [oiUnavailable]="!canImport()" [ngbTooltip]="canImport() ? null : ('…' | translate)" (click)="submit()">
 * ```
 *
 * The native `disabled` stays for what the user can do nothing about: a request in progress, a missing right.
 */
@Directive({
  selector: 'button[oiUnavailable]',
  host: { '[attr.aria-disabled]': 'oiUnavailable() || null' }
})
export class UnavailableDirective {
  readonly oiUnavailable = input.required<boolean>();

  constructor() {
    // captured, to stop the click before the listeners of the template, whichever were registered first
    inject<ElementRef<HTMLButtonElement>>(ElementRef).nativeElement.addEventListener(
      'click',
      event => {
        if (this.oiUnavailable()) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
      },
      { capture: true }
    );
  }
}

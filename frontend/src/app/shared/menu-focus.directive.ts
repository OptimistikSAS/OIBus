import { Directive, ElementRef, inject, input } from '@angular/core';

/**
 * Gives the focus back to the toggle of a menu when one of its actions is chosen, before the action runs. A modal gives the
 * focus back to the element focused when it opened: without this, to an action of a menu since closed, thus to nothing.
 *
 * ```
 * <button type="button" ngbDropdownToggle #menuToggle>…</button>
 * <div ngbDropdownMenu [oiMenuFocus]="menuToggle">
 * ```
 */
@Directive({
  selector: '[oiMenuFocus]'
})
export class MenuFocusDirective {
  /** The button which opens the menu */
  readonly oiMenuFocus = input.required<HTMLElement>();

  constructor() {
    // captured, to move the focus before the listeners of the actions
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement.addEventListener(
      'click',
      event => {
        const action = (event.target as Element).closest('.dropdown-item');
        // an unavailable action does nothing (see UnavailableDirective): it keeps the focus, for its tooltip
        if (action && action.getAttribute('aria-disabled') !== 'true') {
          this.oiMenuFocus().focus({ preventScroll: true });
        }
      },
      { capture: true }
    );
  }
}

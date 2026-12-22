import { expect } from 'vitest';
import { Locator, page, userEvent } from 'vitest/browser';

/**
 * Opens the menu of a row ("Actions — name"), which holds its actions but the edition, and returns the given action of it.
 * The menu is attached to the body, not to the row.
 */
export async function openRowAction(row: Locator, action: string): Promise<Locator> {
  await row.getByRole('button', { name: /^Actions — / }).click();
  return page.getByCss('.dropdown-menu.show').getByRole('button', { name: action, exact: true });
}

/** Clicks an action of the menu of a row */
export async function clickRowAction(row: Locator, action: string): Promise<void> {
  const button = await openRowAction(row, action);
  await button.click();
}

/** Checks that an action of the menu of a row waits for something else (see UnavailableDirective), then closes the menu */
export async function expectRowActionUnavailable(row: Locator, action: string): Promise<void> {
  const button = await openRowAction(row, action);
  await expect.element(button).toHaveAttribute('aria-disabled', 'true');
  await userEvent.keyboard('{Escape}');
  await expect.element(page.getByCss('.dropdown-menu.show')).not.toBeInTheDocument();
}

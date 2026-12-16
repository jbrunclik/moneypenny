/** A chat row's actions live in one menu behind its More button (desktop: shown on hover). */
import type { Locator } from '@playwright/test';

/** Pick `label` from a sidebar row's More menu. */
export async function rowAction(row: Locator, label: string): Promise<void> {
  await row.hover();
  // Checked clicks: the row re-renders when its title arrives
  await row.locator('.conversation-more').click();
  await row.page().getByRole('menuitem', { name: label, exact: true }).click();
}

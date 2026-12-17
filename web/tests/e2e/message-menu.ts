/** A message's actions beyond copy and feedback live in one menu behind its More button. */
import type { Locator } from '@playwright/test';

export async function openMessageMenu(message: Locator): Promise<void> {
  await message.hover();
  await message.locator('.message-more-btn').click();
}

/** Pick `label` from a message's menu. */
export async function messageAction(message: Locator, label: string): Promise<void> {
  await openMessageMenu(message);
  await message.page().getByRole('menuitem', { name: label, exact: true }).click();
}

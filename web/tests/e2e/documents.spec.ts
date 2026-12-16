/**
 * E2E: saved documents (document memory) in the Library - a saved document
 * shows what it holds and when it is used, delete moves it to Recently
 * deleted, restore brings it back. Desktop and mobile.
 */
import { test, expect } from '../global-setup';

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 375, height: 812 }],
] as const) {
  test(`a saved document can be deleted and restored in the Library (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const seeded = await page.request.post('/test/seed-document', {
      data: { title: 'Flat lease', valid_until: '2099-06-30' },
    });
    expect(seeded.ok()).toBeTruthy();

    await page.goto('/#/storage');
    const section = page.locator('.document-section');
    const row = section.locator('.knowledge-row:not(.knowledge-row--deleted)', { hasText: 'Flat lease' });
    await expect(row.locator('.knowledge-meta')).toContainText('Keep until 30 June 2099');

    await row.locator('.knowledge-open').click();
    await expect(page.locator('#document-details')).toContainText('Rent and notice questions');
    await page.locator('#document-details .dialog-close').click();

    await row.locator('.knowledge-more').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(row).toHaveCount(0);
    await expect(section).toContainText('Ask Moneypenny to keep a document you share in a chat.');

    // Kept on the server too: it is still there after a reload
    await page.reload();
    await section.locator('.knowledge-deleted summary').click();
    const deleted = section.locator('.knowledge-row--deleted', { hasText: 'Flat lease' });
    await deleted.getByRole('button', { name: 'Restore' }).click();
    await expect(deleted).toHaveCount(0);
    await expect(row).toBeVisible();

    await page.locator('.library-refresh').click();
    await expect(page.locator('.library-refresh')).toBeEnabled();
    await expect(row).toBeVisible();
  });
}

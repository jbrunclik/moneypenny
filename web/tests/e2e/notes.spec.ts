/**
 * E2E: topic notes in the Library - read, correct, remove a decision, delete
 * and restore, all kept on the server. Desktop and mobile.
 */
import { test, expect } from '../global-setup';

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['mobile', { width: 375, height: 812 }],
] as const) {
  test(`a topic note can be corrected, deleted and restored in the Library (${name})`, async ({ page }) => {
    await page.setViewportSize(viewport);
    const seeded = await page.request.post('/test/seed-note', { data: { title: 'Kitchen knives' } });
    expect(seeded.ok()).toBeTruthy();

    await page.goto('/#/storage');
    const section = page.locator('.note-section');
    const rows = section.locator('.knowledge-row:not(.knowledge-row--deleted)');
    await expect(rows).toContainText('1 decision');
    await rows.locator('.knowledge-open').click();
    const dialog = page.locator('#note-details');
    await expect(dialog).toContainText('Two old knives');
    await expect(dialog).toContainText('1 December 2026');

    await dialog.getByRole('button', { name: 'Edit' }).click();
    await dialog.getByLabel('Title').fill('Knives and boards');
    await dialog.getByRole('button', { name: 'Save' }).click();
    await expect(dialog.locator('.dialog-title')).toHaveText('Knives and boards');

    await dialog.getByRole('button', { name: /Remove the decision/ }).click();
    await page.getByRole('button', { name: 'Remove', exact: true }).last().click();
    await expect(dialog).not.toContainText('Buy the new set');
    await dialog.locator('.dialog-close').click();

    await page.reload();
    await expect(rows).toContainText('Knives and boards');
    await expect(rows).not.toContainText('decision');
    await rows.locator('.knowledge-more').click();
    await page.getByRole('menuitem', { name: 'Delete' }).click();
    await expect(rows).toHaveCount(0);

    await page.reload();
    await section.locator('.knowledge-deleted summary').click();
    await section.getByRole('button', { name: 'Restore' }).click();
    await expect(rows).toContainText('Knives and boards');
  });
}

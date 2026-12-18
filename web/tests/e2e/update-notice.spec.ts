/**
 * E2E: the update notice - a toast pinned above the composer when the server
 * runs a newer build than the page (it was a full-width strip across the top
 * until Dec 18 2026, covering the floating header and sidebar).
 */
import { test, expect } from '../global-setup';
import { appReady } from './waits';

test.describe('Update notice', () => {
  test.beforeEach(async ({ page }) => {
    await page.route('**/api/version', (route) => route.fulfill({ json: { version: 'next-build' } }));
  });

  test('a newer build shows the notice, clear of the message box and header', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    const notice = page.locator('.toast-pinned');
    await expect(notice).toContainText('New version available');
    await expect(notice.locator('.toast-action')).toHaveText('Reload');

    // Covers neither the message box (lifted mid-screen on a new chat) nor
    // the header - the old strip covered the header and sidebar
    type Box = { x: number; y: number; width: number; height: number };
    const apart = (a: Box, b: Box): boolean =>
      a.y + a.height <= b.y || b.y + b.height <= a.y || a.x + a.width <= b.x || b.x + b.width <= a.x;
    const box = (await notice.boundingBox())!;
    expect(apart(box, (await page.locator('.input-container').boundingBox())!)).toBe(true);
    const header = await page.locator('.chat-header').boundingBox();
    if (header) expect(apart(box, header)).toBe(true);
  });

  test('× puts it away', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await expect(page.locator('.toast-pinned')).toBeVisible();
    await page.locator('.toast-pinned .toast-dismiss').click();
    await expect(page.locator('.toast-pinned')).toHaveCount(0);
  });
});

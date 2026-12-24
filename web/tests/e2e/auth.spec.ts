/**
 * E2E tests for authentication flow
 */
import { test, expect } from '../global-setup';
import { appReady } from './waits';

test.describe('Authentication', () => {
  test('a signed-in load shows the user and does not fetch Google Sign-In', async ({ page }) => {
    // Only the login screen needs Google's script; signed-in loads skip it
    const googleRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith('https://accounts.google.com/')) {
        googleRequests.push(request.url());
      }
    });

    await page.goto('/');
    await appReady(page);

    await expect(page.locator('#user-info')).toBeVisible();
    await expect(page.locator('#new-chat-btn')).toBeEnabled();
    await expect(page.locator('#message-input')).toBeVisible();
    expect(googleRequests).toEqual([]);
  });
});

// Log out sits next to Admin in the user menu: it asks first
for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 1024 }],
  ['phone', { width: 375, height: 812 }],
] as const) {
  test.describe(`Log out (${name})`, () => {
    test.use({ viewport });

    test('asks first: Cancel stays signed in, Log out signs out', async ({ page }) => {
      await page.goto('/');
      await appReady(page);
      const openMenu = async (): Promise<void> => {
        // Phones keep the user menu in the sidebar (still open after a Cancel)
        const menuButton = page.locator('#menu-btn');
        const sidebarOpen = await page.locator('#sidebar.open').count();
        if ((await menuButton.isVisible()) && !sidebarOpen) await menuButton.click();
        await page.click('#user-menu-btn');
        await page.click('#logout-btn');
      };
      const modal = page.locator('.modal-container:not(.modal-hidden)');

      await openMenu();
      await expect(modal).toContainText('Log out?');
      await modal.locator('.modal-cancel').click();
      await expect(modal).toHaveCount(0);
      await expect(page.locator('#login-overlay')).toBeHidden();

      await openMenu();
      await modal.locator('.modal-confirm').click();
      await expect(page.locator('#login-overlay')).toBeVisible();
    });
  });
}

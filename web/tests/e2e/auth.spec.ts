/**
 * E2E tests for authentication flow
 */
import { test, expect } from '../global-setup';
import { appReady } from './waits';

test.describe('Authentication', () => {
  test('app loads successfully', async ({ page }) => {
    await page.goto('/');

    // Wait for app to initialize
    await appReady(page);

    // In test mode, auth is bypassed, so we should see the main UI
    await expect(page.locator('#sidebar')).toBeVisible();
    await expect(page.locator('#new-chat-btn')).toBeVisible();
  });

  test('a signed-in load does not fetch Google Sign-In', async ({ page }) => {
    // Only the login screen needs Google's script; signed-in loads skip it
    const googleRequests: string[] = [];
    page.on('request', (request) => {
      if (request.url().startsWith('https://accounts.google.com/')) {
        googleRequests.push(request.url());
      }
    });

    await page.goto('/');
    await appReady(page);

    expect(googleRequests).toEqual([]);
  });

  test('shows user info in sidebar', async ({ page }) => {
    await page.goto('/');

    // Wait for app to load
    await appReady(page);

    // Should show user info after auth (test mode uses test@example.com)
    // Note: In test mode with FLASK_ENV=testing, the auth might be bypassed
    // The actual behavior depends on how the test server handles auth
    const userInfo = page.locator('#user-info');
    await expect(userInfo).toBeVisible();
  });

  test('new chat button is visible', async ({ page }) => {
    await page.goto('/');

    await appReady(page);

    const newChatBtn = page.locator('#new-chat-btn');
    await expect(newChatBtn).toBeVisible();
    await expect(newChatBtn).toBeEnabled();
  });

  test('message input is visible', async ({ page }) => {
    await page.goto('/');

    await page.waitForSelector('#message-input');

    const messageInput = page.locator('#message-input');
    await expect(messageInput).toBeVisible();
  });
});

test.describe('Mobile viewport', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('sidebar is hidden by default on mobile', async ({ page }) => {
    await page.goto('/');

    await appReady(page);

    const sidebar = page.locator('#sidebar');
    // Sidebar should not have 'open' class on mobile initially
    await expect(sidebar).not.toHaveClass(/open/);
  });

  test('menu button is visible on mobile', async ({ page }) => {
    await page.goto('/');

    await appReady(page);

    const menuBtn = page.locator('#menu-btn');
    await expect(menuBtn).toBeVisible();
  });

  test('clicking menu button opens sidebar', async ({ page }) => {
    await page.goto('/');

    await appReady(page);
    await page.click('#menu-btn');

    const sidebar = page.locator('#sidebar');
    await expect(sidebar).toHaveClass(/open/);

    // Overlay should be visible
    const overlay = page.locator('.sidebar-overlay');
    await expect(overlay).toHaveClass(/visible/);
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
      await expect(modal).toContainText('Log out of Moneypenny on this device?');
      await modal.locator('.modal-cancel').click();
      await expect(modal).toHaveCount(0);
      await expect(page.locator('#login-overlay')).toBeHidden();

      await openMenu();
      await modal.locator('.modal-confirm').click();
      await expect(page.locator('#login-overlay')).toBeVisible();
    });
  });
}

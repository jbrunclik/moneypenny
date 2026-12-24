/**
 * E2E tests for the login overlay's layout.
 *
 * E2E tests bypass auth, so the overlay is shown by removing its hidden class;
 * when it shows is tested in tests/unit/startup-auth.test.ts and auth.spec.ts.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady } from './waits';

async function showLoginOverlay(page: Page): Promise<void> {
  await page.goto('/');
  await appReady(page);
  await expect(page.locator('#login-overlay')).toBeHidden();
  await page.evaluate(() => document.getElementById('login-overlay')!.classList.remove('hidden'));
  await expect(page.locator('#login-overlay')).toBeVisible();
}

test.describe('Login Screen', () => {
  test('covers the app with the sign-in box', async ({ page }) => {
    await showLoginOverlay(page);
    const overlay = page.locator('#login-overlay');

    const viewport = page.viewportSize()!;
    expect(await overlay.boundingBox()).toEqual({ x: 0, y: 0, width: viewport.width, height: viewport.height });

    // Nothing behind it shows through or can be clicked
    const background = await overlay.evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(background).toMatch(/^rgb\(/); // opaque: no alpha
    const button = (await page.locator('#new-chat-btn').boundingBox())!;
    const onTop = await page.evaluate(
      ([x, y]) => !!document.elementFromPoint(x!, y!)?.closest('#login-overlay'),
      [button.x + button.width / 2, button.y + button.height / 2]
    );
    expect(onTop).toBe(true);

    const loginBox = page.locator('.login-box');
    await expect(loginBox.locator('h1')).toHaveText('Moneypenny');
    await expect(loginBox.locator('p')).toHaveText('Sign in to continue');
    // Google fills it; the script is not loaded in tests
    await expect(page.locator('#google-login-btn')).toHaveCount(1);
  });

  test('the sign-in box is centered on a phone', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await showLoginOverlay(page);

    const box = (await page.locator('.login-box').boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - 375 / 2)).toBeLessThan(10);
  });
});

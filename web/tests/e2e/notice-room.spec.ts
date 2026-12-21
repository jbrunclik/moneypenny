/**
 * Notices that stay up keep their own room in the thread (core/notice-insets):
 * the offline toast above the composer never covers the last answer of a chat
 * read at the bottom, and the spend banner under the header never covers the
 * first message at the top.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady, openSidebar, scrollSettled } from './waits';

async function openLongChat(page: Page, phone: boolean): Promise<void> {
  const messages = Array.from({ length: 8 }, (_, i) => [
    { role: 'user', content: `Question ${i}` },
    { role: 'assistant', content: `Answer ${i}\n\n${'More of the answer. '.repeat(20)}` },
  ]).flat();
  await page.request.post('/test/seed', { data: { conversations: [{ title: 'Trip', messages }] } });
  await page.goto('/');
  await appReady(page);
  if (phone) await openSidebar(page);
  await page.locator('.conversation-item-wrapper', { hasText: 'Trip' }).click();
  await expect(page.locator('.message.assistant').last()).toContainText('Answer 7');
  await scrollSettled(page);
}

async function bottomOf(page: Page, selector: string): Promise<number> {
  const box = await page.locator(selector).last().boundingBox();
  if (!box) throw new Error(`${selector} not laid out`);
  return box.y + box.height;
}

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 832 }],
  ['phone', { width: 390, height: 844 }],
] as const) {
  test.describe(`Room for notices (${name})`, () => {
    test.use({ viewport });

    test('the offline toast sits below the last answer, and the room goes with it', async ({ page, context }) => {
      await openLongChat(page, name === 'phone');

      await context.setOffline(true);
      const toast = page.locator('.toast-lasting');
      await expect(toast).toBeVisible();
      await scrollSettled(page);
      const toastTop = (await toast.boundingBox())!.y;
      expect(await bottomOf(page, '.message.assistant')).toBeLessThanOrEqual(toastTop);

      await context.setOffline(false);
      await expect(toast).toHaveCount(0);
      await expect
        .poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--notice-bottom')))
        .toBe('0px');
    });

    test('the spend banner sits above the first message at the top', async ({ page }) => {
      await page.route('**/api/users/me/spend-status', (route) =>
        // SpendStatusResponse: today is Money ({usd, formatted})
        route.fulfill({
          json: { today: { usd: 12.4, formatted: '$12.40' }, threshold_usd: 10, over_threshold: true },
        })
      );
      await openLongChat(page, name === 'phone');
      const banner = page.locator('.spend-banner');
      await expect(banner).toContainText('Unusually high usage today ($12.40)');

      await page.locator('#messages').evaluate((el) => el.scrollTo({ top: 0 }));
      await scrollSettled(page);
      const bannerBottom = await bottomOf(page, '.spend-banner');
      const firstTop = (await page.locator('.message').first().boundingBox())!.y;
      expect(firstTop).toBeGreaterThanOrEqual(bannerBottom);
    });
  });
}

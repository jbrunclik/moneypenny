/**
 * Answer feedback: a thumbs-down with a reason on a reply - given, kept over a
 * reload, changed, removed, and seen by another open page after sync
 * (desktop and mobile).
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady } from './waits';

async function setVisibility(page: Page, state: 'hidden' | 'visible'): Promise<void> {
  await page.evaluate((value) => {
    Object.defineProperty(document, 'visibilityState', { value, writable: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);
}

async function askSomething(page: Page): Promise<void> {
  // On mobile, New chat lives in the sidebar
  if (await page.locator('#menu-btn').isVisible()) await page.click('#menu-btn');
  await page.click('#new-chat-btn');
  await page.fill('#message-input', 'When is ballet?');
  await page.click('#send-btn');
  await page.waitForSelector('.message.assistant:not(.streaming)', { timeout: 10_000 });
}

const thumb = (page: Page) => page.locator('.message.assistant').last().locator('.message-feedback-btn');
const sheetItem = (page: Page, label: string) => page.locator('.action-sheet-item', { hasText: label });

for (const viewport of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 375, height: 667 },
]) {
  test.describe(`Answer feedback (${viewport.name})`, () => {
    test.use({ viewport: { width: viewport.width, height: viewport.height } });

    test('give, keep over a reload, change and remove', async ({ page }) => {
      await page.goto('/');
      await appReady(page);
      await askSomething(page);
      // Desktop shows the row on hover
      await page.locator('.message.assistant').last().hover();
      await expect(thumb(page)).toHaveAttribute('aria-pressed', 'false');

      await thumb(page).click();
      await expect(page.locator('.action-sheet-title')).toHaveText('What was wrong?');
      await sheetItem(page, 'Too long').click();
      await expect(thumb(page)).toHaveAttribute('aria-pressed', 'true');
      await expect(thumb(page)).toHaveAttribute('aria-label', /Too long/);

      await page.reload();
      await appReady(page);
      await expect(thumb(page)).toHaveAttribute('aria-pressed', 'true');

      await page.locator('.message.assistant').last().hover();
      await thumb(page).click();
      await sheetItem(page, 'Change reason').click();
      await sheetItem(page, 'Wrong or made up').click();
      await expect(thumb(page)).toHaveAttribute('aria-label', /Wrong or made up/);

      await thumb(page).click();
      await sheetItem(page, 'Remove feedback').click();
      await expect(thumb(page)).toHaveAttribute('aria-pressed', 'false');
    });

    test('another open page sees it after sync', async ({ page, context }) => {
      await page.goto('/');
      await appReady(page);
      await askSomething(page);
      const other = await context.newPage();
      await other.setViewportSize({ width: viewport.width, height: viewport.height });
      await other.goto(page.url());
      await appReady(other);
      await expect(thumb(other)).toHaveAttribute('aria-pressed', 'false');

      await page.locator('.message.assistant').last().hover();
      await thumb(page).click();
      await sheetItem(page, "Didn't do what I asked").click();
      await expect(thumb(page)).toHaveAttribute('aria-pressed', 'true');

      await setVisibility(other, 'hidden');
      await setVisibility(other, 'visible');
      await expect(thumb(other)).toHaveAttribute('aria-pressed', 'true', { timeout: 15_000 });
    });
  });
}

test.describe('Answer feedback (batch mode)', () => {
  test('a batch reply gets the thumb too', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    const streamBtn = page.locator('#stream-btn');
    if ((await streamBtn.getAttribute('aria-pressed')) !== 'false') await streamBtn.dispatchEvent('click');
    await askSomething(page);
    await page.locator('.message.assistant').last().hover();
    await thumb(page).click();
    await sheetItem(page, 'Too long').click();
    await expect(thumb(page)).toHaveAttribute('aria-pressed', 'true');
  });
});

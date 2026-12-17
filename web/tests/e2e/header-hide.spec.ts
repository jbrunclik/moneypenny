/**
 * Phones: the top bar leaves its room to the chat while the user reads down.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { wheelMessages } from './gestures';
import { appReady, openSidebar, scrollSettled } from './waits';

const messages = Array.from({ length: 30 }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user',
  content: `Message ${i + 1} ` + 'lorem ipsum '.repeat(20),
}));

async function openLongChat(page: Page): Promise<void> {
  const seeded = await page.request.post('/test/seed', { data: { conversations: [{ title: 'History', messages }] } });
  expect(seeded.ok()).toBeTruthy();
  await page.goto('/');
  await appReady(page);
  if (await page.locator('#menu-btn').isVisible()) await openSidebar(page);
  await page.locator('.conversation-item-wrapper', { hasText: 'History' }).click();
  await expect(page.locator('.message', { hasText: 'Message 30' })).toBeVisible();
  await scrollSettled(page);
}

const bar = '#chat-header';

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 664 } });

  test('the bar hides on the way down, returns on the way up, and moves no text', async ({ page }) => {
    await openLongChat(page);
    await expect(page.locator(bar)).toBeVisible(); // opening scrolled to the end by itself
    await wheelMessages(page, -1500);
    await scrollSettled(page);
    await expect(page.locator(bar)).toBeVisible();

    await wheelMessages(page, 300);
    await expect(page.locator(bar)).toBeHidden();
    await scrollSettled(page);
    const textTop = (): Promise<number> =>
      page.locator('.message', { hasText: 'Message 30' }).evaluate((el) => el.getBoundingClientRect().top);
    const before = await textTop();
    await page.evaluate(() => document.documentElement.classList.remove('header-hidden'));
    expect(await textTop()).toBe(before);
    await page.evaluate(() => document.documentElement.classList.add('header-hidden'));

    await wheelMessages(page, -80);
    await expect(page.locator(bar)).toBeVisible();
    await page.click('#menu-btn');
    await expect(page.locator('#sidebar')).toHaveClass(/open/);
  });

  test('a new message brings it back', async ({ page }) => {
    await openLongChat(page);
    await wheelMessages(page, -1500);
    await scrollSettled(page);
    await wheelMessages(page, 300);
    await expect(page.locator(bar)).toBeHidden();
    await page.fill('#message-input', 'New question');
    await page.click('#send-btn');
    await expect(page.locator(bar)).toBeVisible();
    await page.waitForSelector('.message.assistant:not(.streaming) >> nth=-1');
    await scrollSettled(page);
    await expect(page.locator(bar)).toBeVisible(); // our own scroll to the new turn hid nothing
  });
});

test('on a desktop it stays', async ({ page }) => {
  await openLongChat(page);
  await wheelMessages(page, -1000);
  await scrollSettled(page);
  await wheelMessages(page, 300);
  await scrollSettled(page);
  await expect(page.locator(bar)).toBeVisible();
});

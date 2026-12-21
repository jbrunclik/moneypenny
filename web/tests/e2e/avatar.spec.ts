/**
 * The face beside a reply: level with its first line, progress or answer, and
 * still where it was when the one becomes the other (desktop; phones show none).
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady, pageSettled } from './waits';

const middle = (page: Page, selector: string): Promise<number> =>
  page.locator(selector).last().evaluate((el) => {
    const { top, height } = el.getBoundingClientRect();
    return top + height / 2;
  });

test.use({ viewport: { width: 1280, height: 800 } });

test('the face is level with the progress line, then with the answer', async ({ page }) => {
  await page.request.post('/test/set-emit-thinking', { data: { emit: true, text: 'Comparing', until_released: true } });
  await page.goto('/');
  await appReady(page);
  await page.fill('#message-input', 'Which route?');
  await page.click('#send-btn');
  await expect(page.locator('.thinking-line')).toBeVisible();
  await pageSettled(page);
  const face = await middle(page, '.message-avatar');
  expect(Math.abs(face - (await middle(page, '.thinking-line')))).toBeLessThanOrEqual(1);

  await page.request.post('/test/release-thinking');
  await page.locator('.message.assistant:not(.streaming) .message-actions').waitFor();
  await pageSettled(page);
  expect(Math.abs((await middle(page, '.message-avatar')) - (await middle(page, '.thinking-toggle')))).toBeLessThanOrEqual(1);
});

test('without streaming the face waits where the reply puts it, level with the dots', async ({ page }) => {
  await page.request.post('/test/set-batch-delay', { data: { delay_ms: 3000 } });
  await page.goto('/');
  await appReady(page);
  await page.locator('#stream-btn').dispatchEvent('click');
  await expect(page.locator('#stream-btn')).toHaveAttribute('aria-pressed', 'false');
  await page.fill('#message-input', 'Which route?');
  await page.click('#send-btn');
  await expect(page.locator('.message-loading .loading-dots')).toBeVisible();
  await pageSettled(page);
  const waiting = await page.locator('.message-loading .message-avatar').boundingBox();
  expect(Math.abs((await middle(page, '.message-loading .message-avatar')) - (await middle(page, '.message-loading .loading-dots')))).toBeLessThanOrEqual(1);

  await page.locator('.message.assistant .message-actions').waitFor();
  await pageSettled(page);
  const answered = await page.locator('.message.assistant .message-avatar').boundingBox();
  expect(answered?.x).toBeCloseTo(waiting?.x ?? NaN, 0);
  expect(answered?.y).toBeCloseTo(waiting?.y ?? NaN, 0);
});

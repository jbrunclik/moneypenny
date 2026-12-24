/**
 * A user message is text: markup in it is shown, not run, and its URLs are
 * links. The URL cases are unit tests (tests/unit/linkify.test.ts,
 * tests/component/user-message-links.test.ts).
 */
import { test, expect } from '../global-setup';
import { appReady } from './waits';

test('escapes HTML in a user message and links its URL', async ({ page }) => {
  await page.goto('/');
  await appReady(page);
  await page.click('#new-chat-btn');

  await page.fill('#message-input', 'Check <script>window.__xss = true</script> and https://example.com');
  await page.click('#send-btn');

  const userMessage = page.locator('.message.user');
  await expect(userMessage).toContainText('<script>window.__xss = true</script>');
  const link = userMessage.locator('a[href="https://example.com"]');
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  expect(await page.evaluate(() => '__xss' in window)).toBe(false);
});

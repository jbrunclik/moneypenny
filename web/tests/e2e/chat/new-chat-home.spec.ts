/**
 * New Chat is the "no active chat" home state: no sidebar row is active
 * until the first message saves the chat.
 */
import { test, expect } from './fixtures';
import { appReady, serverReplySaved } from '../waits';

test.describe('Chat - New Chat home state', () => {
  test('New Chat shows no active row until the first send', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    await page.click('#new-chat-btn');
    await expect(page.locator('.welcome-message')).toBeVisible();
    await expect(page.locator('.conversation-item-wrapper.active')).toHaveCount(0);
    await expect(page.locator('.conversation-item-wrapper[data-conv-id^="temp-"]')).toHaveCount(0);

    await page.fill('#message-input', 'Hello from the home state');
    await page.click('#send-btn');
    await page.waitForURL(/\/conversations\//);
    await serverReplySaved(page);

    await expect(page.locator('.conversation-item-wrapper.active')).toHaveCount(1);
  });
});

test.describe('Chat - New Chat home state (mobile)', () => {
  test.use({ viewport: { width: 375, height: 812 } });

  test('New Chat closes the sidebar even when already on the unsaved chat', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    const sidebar = page.locator('#sidebar');

    await page.click('#menu-btn');
    await expect(sidebar).toHaveClass(/open/);
    await page.click('#new-chat-btn');
    await expect(sidebar).not.toHaveClass(/open/);
    // The slide-out still covers the menu button: a tap before it ends hits the sidebar
    await expect(sidebar).not.toBeInViewport();

    // Already home: the reopened sidebar highlights nothing, and New Chat still closes it
    await page.click('#menu-btn');
    await expect(sidebar).toHaveClass(/open/);
    await expect(page.locator('.conversation-item-wrapper.active')).toHaveCount(0);
    await page.click('#new-chat-btn');
    await expect(sidebar).not.toHaveClass(/open/);
  });
});

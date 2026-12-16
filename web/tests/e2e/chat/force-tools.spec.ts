/**
 * E2E tests for force tools (search button) functionality
 */
import { test, expect } from './fixtures';
import { appReady } from '../waits';

test.describe('Chat - Force Tools', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
  });

  test('web search is chosen in the options menu and shows as a chip', async ({ page }) => {
    const searchBtn = page.locator('#search-btn');
    await expect(searchBtn).toBeHidden();
    await page.click('#toolbar-options-btn');
    await searchBtn.click();
    await expect(searchBtn).toBeHidden();
    const chip = page.locator('.composer-mode', { hasText: 'Web · next message' });
    await expect(chip).toBeVisible();

    // The chip turns it off again
    await chip.getByRole('button', { name: 'Turn off web search' }).click();
    await expect(chip).toHaveCount(0);
    await expect(searchBtn).not.toHaveClass(/active/);
  });

  test('search button toggles active state', async ({ page }) => {
    const searchBtn = page.locator('#search-btn');

    // Initially not active
    await expect(searchBtn).not.toHaveClass(/active/);

    // Click to activate
    await searchBtn.dispatchEvent('click');
    await expect(searchBtn).toHaveClass(/active/);

    // Click to deactivate
    await searchBtn.dispatchEvent('click');
    await expect(searchBtn).not.toHaveClass(/active/);
  });

  test('search button deactivates after sending message', async ({ page }) => {
    const searchBtn = page.locator('#search-btn');

    // Activate search
    await searchBtn.dispatchEvent('click');
    await expect(searchBtn).toHaveClass(/active/);

    // Send message
    await page.fill('#message-input', 'Search for something');
    await page.click('#send-btn');

    // Wait for response
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Search button should be deactivated (one-shot)
    await expect(searchBtn).not.toHaveClass(/active/);
  });
});

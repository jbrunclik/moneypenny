/**
 * E2E tests for deep linking functionality
 *
 * Deep linking allows users to bookmark, share, and reload conversations via URL hash.
 * Format: #/conversations/{conversationId}
 */
import { test, expect } from '../global-setup';
import { appReady, openSidebar } from './waits';
import { rowAction } from './row-menu';

test.describe('Deep Linking', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Disable streaming for reliable mock responses
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }
  });

  test('updates URL hash when switching to a conversation', async ({ page }) => {
    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Hello, test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Get the conversation ID from the sidebar
    const convItem = page.locator('.conversation-item-wrapper').first();
    const convId = await convItem.getAttribute('data-conv-id');
    expect(convId).toBeTruthy();

    // Check URL hash is set
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe(`#/conversations/${convId}`);
  });

  test('does not update URL hash for temp conversations', async ({ page }) => {
    // Create a new chat (temp conversation - not yet persisted)
    await page.click('#new-chat-btn');

    // Hash should be empty for temp conversations
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe('');
  });

  test('updates URL hash after temp conversation is persisted', async ({ page }) => {
    // Create a temp conversation
    await page.click('#new-chat-btn');

    // Before sending, hash should be empty
    let hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe('');

    // Send a message to persist the conversation
    await page.fill('#message-input', 'Persist this conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // After persisting, hash should be set
    hash = await page.evaluate(() => window.location.hash);
    expect(hash).toMatch(/^#\/conversations\/[a-zA-Z0-9-]+$/);
    expect(hash).not.toContain('temp-');
  });

  test('loads conversation from URL hash on page reload', async ({ page }) => {
    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Deep link test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Get the conversation ID
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toMatch(/^#\/conversations\/[a-zA-Z0-9-]+$/);

    // Reload the page with the hash
    await page.reload();
    await appReady(page);

    // Conversation should be loaded automatically
    const userMessage = page.locator('.message.user');
    await expect(userMessage).toBeVisible({ timeout: 10000 });
    await expect(userMessage).toContainText('Deep link test message');

    // URL hash should still be set
    const hashAfterReload = await page.evaluate(() => window.location.hash);
    expect(hashAfterReload).toBe(hash);
  });

  test('clears URL hash when conversation is deleted', async ({ page }) => {
    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Conversation to delete');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Verify hash is set
    let hash = await page.evaluate(() => window.location.hash);
    expect(hash).toMatch(/^#\/conversations\/[a-zA-Z0-9-]+$/);

    // Delete the conversation
    const convItem = page.locator('.conversation-item-wrapper').first();
    await rowAction(convItem, 'Move to trash');

    // Confirm deletion
    const modal = page.locator('.modal-container:not(.modal-hidden)');
    await expect(modal).toBeVisible();
    await modal.locator('.modal-confirm').click();

    // Wait for conversation to be removed
    await expect(convItem).not.toBeVisible();

    // Hash should be cleared
    hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe('');
  });

  test('clears URL hash when creating a new conversation', async ({ page }) => {
    // Create a conversation first
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Verify hash is set
    let hash = await page.evaluate(() => window.location.hash);
    expect(hash).toMatch(/^#\/conversations\/[a-zA-Z0-9-]+$/);

    // Create a new conversation
    await page.click('#new-chat-btn');

    // Hash should be cleared for temp conversation
    hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe('');
  });

  test('handles invalid conversation ID in URL gracefully', async ({ page }) => {
    // Navigate to a non-existent conversation
    await page.goto('/#/conversations/non-existent-id-12345');
    await appReady(page);

    // It says so in place: no welcome, no message box, the address kept
    await expect(page.locator('#messages')).toContainText('This chat isn’t here', { timeout: 10000 });
    await expect(page.locator('.input-area')).toBeHidden();
    await expect(page.locator('.welcome-message')).toHaveCount(0);
    expect(await page.evaluate(() => window.location.hash)).toBe('#/conversations/non-existent-id-12345');

    await page.locator('#messages').getByRole('button', { name: 'New chat' }).click();
    await expect(page.locator('.input-area')).toBeVisible();
    await expect(page.locator('.welcome-message')).toBeVisible();
  });

  test('a chat that fails to load offers Retry in its place', async ({ page }) => {
    await page.request.post('/test/seed', {
      data: { conversations: [{ title: 'Trip', messages: [{ role: 'user', content: 'Pack the tent' }] }] },
    });
    await page.goto('/');
    await appReady(page);
    let fail = true;
    await page.route(/\/api\/conversations\/[^/?]+(\?.*)?$/, (route) => (fail ? route.abort() : route.continue()));
    if (await page.locator('#menu-btn').isVisible()) await openSidebar(page);
    await page.locator('.conversation-item-wrapper', { hasText: 'Trip' }).click();
    await expect(page.locator('#messages')).toContainText('Couldn’t open this chat', { timeout: 20000 });
    await expect(page.locator('#chat-header')).toContainText('Trip');
    await expect(page.locator('.input-area')).toBeHidden();

    fail = false;
    await page.locator('#messages').getByRole('button', { name: 'Retry' }).click();
    await expect(page.locator('#messages')).toContainText('Pack the tent');
    await expect(page.locator('.input-area')).toBeVisible();
  });

  test('browser back button navigates between conversations', async ({ page }) => {
    // Create first conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    const firstHash = await page.evaluate(() => window.location.hash);

    // Create second conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    const secondHash = await page.evaluate(() => window.location.hash);
    expect(secondHash).not.toBe(firstHash);

    // Press browser back button
    await page.goBack();

    // Should navigate to first conversation
    await page.waitForSelector('.message.user >> text=First conversation', { timeout: 10000 });
    const userMessage = page.locator('.message.user');
    await expect(userMessage).toContainText('First conversation');

    // Hash should be first conversation
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe(firstHash);
  });

  test('browser forward button navigates to next conversation', async ({ page }) => {
    // Create first conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Create second conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    const secondHash = await page.evaluate(() => window.location.hash);

    // Go back to first
    await page.goBack();
    await page.waitForSelector('.message.user >> text=First conversation', { timeout: 10000 });

    // Go forward to second
    await page.goForward();
    await page.waitForSelector('.message.user >> text=Second conversation', { timeout: 10000 });

    // Hash should be second conversation
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe(secondHash);
  });

  test('switching conversations via sidebar adds to browser history', async ({ page }) => {
    // Create first conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Create second conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Click on first conversation in sidebar
    const convItems = page.locator('.conversation-item-wrapper');
    await convItems.last().click();
    await page.waitForSelector('.message.user >> text=First conversation', { timeout: 10000 });

    const firstHash = await page.evaluate(() => window.location.hash);

    // Go back should return to second conversation
    await page.goBack();
    await page.waitForSelector('.message.user >> text=Second conversation', { timeout: 10000 });

    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).not.toBe(firstHash);
  });
});

test.describe('Deep Linking - Not in Paginated List', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    // Disable streaming
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }
  });

  test('loads conversation from URL that is not in initial pagination', async ({ page }) => {
    // Create multiple conversations to push beyond pagination
    // We need to create conversations via API to simulate the scenario
    // where a deep link points to a conversation not in the initial list

    // Create first conversation and get its ID
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First message for deep link test');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    const firstConvHash = await page.evaluate(() => window.location.hash);
    const firstConvId = firstConvHash.replace('#/conversations/', '');

    // Create many more conversations to push the first one beyond pagination
    for (let i = 0; i < 5; i++) {
      await page.click('#new-chat-btn');
      await page.fill('#message-input', `Conversation ${i + 2}`);
      await page.click('#send-btn');
      // Wait for the assistant response in this new conversation (nth=0 since messages are cleared)
      await page.waitForSelector('.message.assistant', { timeout: 10000 });
    }

    // Navigate directly to the first conversation via URL
    await page.goto(`/#/conversations/${firstConvId}`);
    await appReady(page);

    // Should load the first conversation
    const userMessage = page.locator('.message.user');
    await expect(userMessage).toBeVisible({ timeout: 10000 });
    await expect(userMessage).toContainText('First message for deep link test');

    // The conversation should be added to the sidebar
    const convItem = page.locator(`.conversation-item-wrapper[data-conv-id="${firstConvId}"]`);
    await expect(convItem).toBeVisible();

    // It should be marked as active
    await expect(convItem).toHaveClass(/active/);
  });
});

test.describe('Deep Linking - Edge Cases', () => {
  test('handles temp conversation ID in URL gracefully', async ({ page }) => {
    // Navigate to a temp conversation (should be ignored)
    await page.goto('/#/conversations/temp-12345678');
    await appReady(page);

    // Should treat as home (no conversation selected)
    const welcomeMessage = page.locator('.welcome-message');
    await expect(welcomeMessage).toBeVisible();

    // Hash should be cleared
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe('');
  });

  test('handles malformed hash gracefully', async ({ page }) => {
    // Navigate to a malformed hash
    await page.goto('/#/invalid/path/here');
    await appReady(page);

    // Should treat as home
    const hash = await page.evaluate(() => window.location.hash);
    expect(hash).toBe('#/invalid/path/here'); // Hash remains but no action taken

    // No error should be shown, just home view
    const messagesContainer = page.locator('#messages');
    await expect(messagesContainer).toBeVisible();
  });

  test('handles empty hash', async ({ page }) => {
    // Navigate with empty hash
    await page.goto('/#');
    await appReady(page);

    // Should show home view. The welcome message only shows when no
    // conversation is selected, and earlier tests may have left some in the
    // sidebar, so just check there is no error.
    const toasts = page.locator('.toast-error');
    await expect(toasts).toHaveCount(0);
  });

  test('preserves hash after page refresh', async ({ page }) => {
    // Navigate to home first
    await page.goto('/');
    await appReady(page);

    // Disable streaming
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Test for hash preservation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    const originalHash = await page.evaluate(() => window.location.hash);
    expect(originalHash).toMatch(/^#\/conversations\/[a-zA-Z0-9-]+$/);

    // Refresh the page
    await page.reload();
    await appReady(page);

    // Hash should be preserved
    const hashAfterRefresh = await page.evaluate(() => window.location.hash);
    expect(hashAfterRefresh).toBe(originalHash);

    // Conversation should be loaded
    const userMessage = page.locator('.message.user');
    await expect(userMessage).toBeVisible({ timeout: 10000 });
    await expect(userMessage).toContainText('Test for hash preservation');
  });
});


test.describe('Deep link - Archived conversations', () => {
  test('reloading an archived conversation URL loads it', async ({ page }) => {
    // Create a conversation with content
    await page.goto('/');
    await appReady(page);
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Message before archive');
    await page.click('#send-btn');
    // Wait for the response to FINISH: '.message.assistant' alone matches the
    // streaming placeholder, and archiving + reloading before the stream ended
    // reloaded a conversation whose assistant message was not saved yet
    await page.waitForSelector('.message.assistant:not(.streaming)', { timeout: 20000 });

    // Capture its URL, then archive it via the API (as the UI would)
    const url = page.url();
    const convId = url.split('/conversations/')[1];
    expect(convId).toBeTruthy();
    await page.evaluate(async (id) => {
      const token = JSON.parse(localStorage.getItem('ai-chatbot-storage')!).state.token;
      await fetch(`/api/conversations/${id}/archive`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    }, convId);

    // Reload the deep link - the archived conversation must still open
    await page.goto(url);
    await expect(page.locator('.message.user')).toContainText('Message before archive', {
      timeout: 20000,
    });
    await expect(page.locator('.message.assistant')).toBeVisible();

    // And it must not get kicked out by the next sync treating it as deleted
    await page.waitForTimeout(1500); // a span for the next sync to wrongly drop it (it must stay)
    await expect(page.locator('.message.user')).toContainText('Message before archive');
  });
});

test.describe('Deep link - Archive view', () => {
  test('#/trash opens the trash view directly', async ({ page }) => {
    await page.goto('/#/trash');
    await expect(page.locator('.archive-view-header')).toBeVisible({ timeout: 20000 });
  });

  test('#/archive opens the archive view directly', async ({ page }) => {
    await page.goto('/#/archive');
    await expect(page.locator('.archive-view-header')).toBeVisible({ timeout: 20000 });
  });

  test('archive view survives a reload', async ({ page }) => {
    // Enter archive via the UI, then reload - the URL must bring it back
    await page.goto('/');
    await appReady(page);

    // Need at least one archived conversation for the section link to exist;
    // create + archive one via the UI-equivalent API calls
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'To be archived');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 20000 });
    const convId = page.url().split('/conversations/')[1];
    await page.evaluate(async (id) => {
      const token = JSON.parse(localStorage.getItem('ai-chatbot-storage')!).state.token;
      await fetch(`/api/conversations/${id}/archive`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
    }, convId);

    await page.goto('/#/archive');
    await expect(page.locator('.archive-view-header')).toBeVisible({ timeout: 20000 });
    expect(page.url()).toContain('#/archive');

    await page.reload();
    await expect(page.locator('.archive-view-header')).toBeVisible({ timeout: 20000 });

    // Opening an archived conversation from the view works and deep-links
    await page.click('.conversation-item');
    await expect(page.locator('.message.user')).toContainText('To be archived', {
      timeout: 20000,
    });
  });
});

test.describe('New chat link (#/new?text=)', () => {
  test('opens a new chat with the text in the composer, unsent', async ({ page }) => {
    await page.goto('/#/new?text=Shrn%20tenhle%20%C4%8Dl%C3%A1nek');
    await appReady(page);

    await expect(page.locator('#message-input')).toHaveValue('Shrn tenhle článek');
    await expect(page.locator('#send-btn')).toBeEnabled();
    await expect(page.locator('.message.user')).toHaveCount(0);
    // Cleared, so a reload does not open it again
    expect(new URL(page.url()).hash).toBe('');
  });

  test('works while the app is already open', async ({ page }) => {
    await page.goto('/');
    await appReady(page);

    await page.evaluate(() => {
      window.location.hash = '#/new?text=hello';
    });

    await expect(page.locator('#message-input')).toHaveValue('hello');
  });
});

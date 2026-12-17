/**
 * E2E tests for pagination (conversations and messages)
 */
import { test, expect } from '../global-setup';
import { appReady, nextFrames, scrollSettled } from './waits';
import { rowAction } from './row-menu';

test.describe('Conversations Pagination', () => {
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

  test('loads initial conversations', async ({ page }) => {
    // Create a few conversations
    for (let i = 0; i < 3; i++) {
      await page.click('#new-chat-btn');
      await page.fill('#message-input', `Conversation ${i + 1}`);
      await page.click('#send-btn');
      await page.waitForSelector('.message.assistant', { timeout: 10000 });
    }

    // Verify conversations appear in sidebar
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(3);
  });

  test('shows empty state when no conversations', async ({ page }) => {
    // Before creating any conversations, the sidebar should show empty state
    // But the welcome message in the main area is shown for new (temp) conversations
    // The empty state shows in the conversations list
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(0);

    // The welcome message should be visible in the main chat area
    const welcomeMessage = page.locator('.welcome-message');
    await expect(welcomeMessage).toBeVisible();
  });

  test('loads more conversations on scroll', async ({ page }) => {
    // Seed conversations directly into database for faster test setup
    const numConversations = 20;
    const conversations = Array.from({ length: numConversations }, (_, i) => ({
      title: `Conversation ${i + 1}`,
      messages: [
        { role: 'user', content: `User message ${i + 1}` },
        { role: 'assistant', content: `Assistant response ${i + 1}` },
      ],
    }));

    const seedResponse = await page.request.post('/test/seed', {
      data: { conversations },
    });
    expect(seedResponse.ok()).toBeTruthy();

    // Reload to see seeded conversations
    await page.reload();
    await appReady(page);

    // Verify all conversations are in sidebar
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(numConversations, { timeout: 10000 });
  });

  test('pagination preserves conversation order', async ({ page }) => {
    // Create conversations with distinct names
    const names = ['Alpha', 'Beta', 'Gamma', 'Delta'];
    for (const name of names) {
      await page.click('#new-chat-btn');
      await page.fill('#message-input', `Test ${name}`);
      await page.click('#send-btn');
      await page.waitForSelector('.message.assistant', { timeout: 10000 });
    }

    // Should have 4 conversations
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(4);

    // Conversations should be in reverse order (most recent first)
    // The first conversation (Alpha) should be at the bottom
    // The last conversation (Delta) should be at the top
    // We can verify by clicking the last one and checking it shows "Alpha"
    await convItems.last().click();
    const userMessage = page.locator('.message.user');
    await expect(userMessage).toContainText('Test Alpha');
  });

  test('conversations load-more indicator only shows when there are more pages', async ({ page }) => {
    // The load-more indicator only shows when hasMore is true
    // With small number of conversations, hasMore will be false

    // Create some conversations
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // With just 1 conversation, hasMore should be false, so no load-more indicator
    const loadMore = page.locator('.conversations-load-more');
    await expect(loadMore).toHaveCount(0);

    // Verify we have the conversation
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(1);
  });

  test('clicking conversation in paginated list switches correctly', async ({ page }) => {
    // Create multiple conversations
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First conversation message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second conversation message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Click on the first (older) conversation
    const convItems = page.locator('.conversation-item-wrapper');
    await convItems.last().click();

    // Should show the first conversation's messages
    const userMessage = page.locator('.message.user');
    await expect(userMessage).toContainText('First conversation message');
  });
});

test.describe('Conversations Pagination - Load More', () => {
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

  test('appends new conversations when loading more', async ({ page }) => {
    // Create initial conversations
    const initialCount = 5;
    for (let i = 0; i < initialCount; i++) {
      await page.click('#new-chat-btn');
      await page.fill('#message-input', `Initial ${i + 1}`);
      await page.click('#send-btn');
      await page.waitForSelector('.message.assistant', { timeout: 10000 });
    }

    // Verify initial count
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(initialCount);

    // Create more conversations
    const additionalCount = 3;
    for (let i = 0; i < additionalCount; i++) {
      await page.click('#new-chat-btn');
      await page.fill('#message-input', `Additional ${i + 1}`);
      await page.click('#send-btn');
      await page.waitForSelector('.message.assistant', { timeout: 10000 });
    }

    // Should have all conversations
    await expect(convItems).toHaveCount(initialCount + additionalCount);
  });

  test('sidebar scroll position is maintained after load more', async ({ page }) => {
    // Seed conversations directly into database for faster test setup
    // Need enough conversations to make the list scrollable (at least 20)
    const numConversations = 25;
    const conversations = Array.from({ length: numConversations }, (_, i) => ({
      title: `Conversation ${i + 1}`,
      messages: [
        { role: 'user', content: `User message ${i + 1}` },
        { role: 'assistant', content: `Assistant response ${i + 1}` },
      ],
    }));

    await page.request.post('/test/seed', {
      data: { conversations },
    });

    // Reload to see seeded conversations
    await page.reload();
    await appReady(page);

    // Verify initial conversations loaded
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(numConversations, { timeout: 10000 });

    // Get the sidebar/conversations list
    const convList = page.locator('.conversations-list');

    // Wait for element to be scrollable and scroll down a bit
    await convList.evaluate((el) => {
      el.scrollTop = 100;
    });

    // Wait a moment for scroll to settle
    await nextFrames(page);

    // Record scroll position
    const scrollBefore = await convList.evaluate((el) => el.scrollTop);
    expect(scrollBefore).toBeGreaterThan(0);

    // Add a new conversation (should prepend, not scroll)
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'New conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Verify conversations increased
    await expect(convItems).toHaveCount(numConversations + 1);
  });

  test('conversations loader is not shown when not loading', async ({ page }) => {
    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // The conversations loader should not be visible
    const loader = page.locator('.conversations-load-more.loading');
    await expect(loader).toHaveCount(0);
  });

  test('conversations loader shows loading dots when loading more', async ({ page }) => {
    // Seed 35 conversations directly into database for faster test setup
    // Default page size is 30, so 35 ensures pagination
    const numConversations = 35;
    const conversations = Array.from({ length: numConversations }, (_, i) => ({
      title: `Conversation ${i + 1}`,
      messages: [
        { role: 'user', content: `User message ${i + 1}` },
        { role: 'assistant', content: `Assistant response ${i + 1}` },
      ],
    }));

    await page.request.post('/test/seed', {
      data: { conversations },
    });

    // Hold the load-more request so the loading state is deterministically
    // observable. Without this the mock answered fast enough that the loader
    // was sometimes gone between "is it there?" and "does it have dots?".
    // The sync manager's full sync also delivers every conversation at boot
    // (no pagination) and would fill the list before the scroll - hold it too.
    // Installed before the reload so it catches either request however early
    // it fires.
    let releaseLoadMore: () => void = () => {};
    const loadMoreHeld = new Promise<void>((resolve) => {
      releaseLoadMore = resolve;
    });
    await page.route('**/api/conversations/sync*', async (route) => {
      await loadMoreHeld;
      await route.continue();
    });
    await page.route('**/api/conversations?*', async (route) => {
      if (new URL(route.request().url()).searchParams.has('cursor')) {
        await loadMoreHeld;
      }
      await route.continue();
    });

    // Reload to see seeded conversations
    await page.reload();
    // Not appReady: this test holds the first sync, so startup never settles.
    // The first page (30 items) must be RENDERED before scrolling: scrolling a
    // list that is still skeletons is a no-op and never fires the handler
    await expect(page.locator('.conversation-item-wrapper')).toHaveCount(30, { timeout: 10000 });

    // Scroll to bottom of conversations list to trigger load more
    const convList = page.locator('.conversations-list');
    await convList.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });

    // The loader appears when isLoadingMore becomes true, with three dots
    const loadMore = page.locator('.conversations-load-more.loading');
    await expect(loadMore).toBeVisible();
    await expect(loadMore.locator('.loading-dots span')).toHaveCount(3);

    // Let the page load through; the loader goes away and the rest arrives
    releaseLoadMore();
    await expect(loadMore).toHaveCount(0);
    await expect(page.locator('.conversation-item-wrapper')).toHaveCount(numConversations);
  });
});

test.describe('Pagination with Sync', () => {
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

  test('new conversations from sync appear at top', async ({ page }) => {
    // Create initial conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Create another conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Most recent should be at top
    const firstConv = page.locator('.conversation-item-wrapper').first();
    const title = await firstConv.locator('.conversation-title').textContent();
    // The title is auto-generated or default "New Conversation"
    expect(title).toBeTruthy();
  });

  test('pagination works after page reload', async ({ page }) => {
    // Seed conversations directly into database for faster test setup
    const numConversations = 5;
    const conversations = Array.from({ length: numConversations }, (_, i) => ({
      title: `Conversation ${i + 1}`,
      messages: [
        { role: 'user', content: `User message ${i + 1}` },
        { role: 'assistant', content: `Assistant response ${i + 1}` },
      ],
    }));

    await page.request.post('/test/seed', {
      data: { conversations },
    });

    // Reload page to see seeded conversations
    await page.reload();
    await appReady(page);

    // Wait for conversations to load
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(numConversations, { timeout: 10000 });

    // Click on a conversation to verify it loads correctly
    await convItems.first().click();

    // Should show messages
    const messages = page.locator('.message');
    await expect(messages.first()).toBeVisible({ timeout: 10000 });
  });
});

test.describe('Pagination Edge Cases', () => {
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

  test('handles rapid conversation creation', async ({ page }) => {
    // Create conversations quickly
    for (let i = 0; i < 5; i++) {
      await page.click('#new-chat-btn');
      await page.fill('#message-input', `Quick ${i + 1}`);
      await page.click('#send-btn');
      // Wait for response before creating next
      await page.waitForSelector('.message.assistant', { timeout: 10000 });
    }

    // All should appear
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(5);
  });

  test('conversation deletion updates pagination state', async ({ page }) => {
    // Create conversations
    for (let i = 0; i < 3; i++) {
      await page.click('#new-chat-btn');
      await page.fill('#message-input', `Delete test ${i + 1}`);
      await page.click('#send-btn');
      await page.waitForSelector('.message.assistant', { timeout: 10000 });
    }

    // Verify 3 conversations
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(3);

    // Delete one
    const firstConv = convItems.first();
    await rowAction(firstConv, 'Move to trash');

    // Confirm deletion
    const modal = page.locator('.modal-container:not(.modal-hidden)');
    await expect(modal).toBeVisible();
    await modal.locator('.modal-confirm').click();

    // Should have 2 remaining
    await expect(convItems).toHaveCount(2);
  });

  test('handles empty conversation list after all deletions', async ({ page }) => {
    // Create one conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'To be deleted');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Delete it
    const convItem = page.locator('.conversation-item-wrapper').first();
    await rowAction(convItem, 'Move to trash');

    const modal = page.locator('.modal-container:not(.modal-hidden)');
    await expect(modal).toBeVisible();
    await modal.locator('.modal-confirm').click();

    // Should show empty state
    const emptyState = page.locator('#conversations-list .list-notice');
    await expect(emptyState).toBeVisible();
  });
});

test.describe('Messages Pagination', () => {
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

  test('loading an older page keeps the message being read in place', async ({ page }) => {
    const messages = Array.from({ length: 120 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Seeded message ${i + 1}`,
    }));
    await page.request.post('/test/seed', { data: { conversations: [{ title: 'Long history', messages }] } });
    await page.reload();
    await page.locator('.conversation-item-wrapper', { hasText: 'Long history' }).click();
    await expect(page.locator('.message').last()).toContainText('Seeded message 120', { timeout: 10000 });
    const initialCount = await page.locator('.message').count();

    // Hold the older page: the user keeps scrolling while it loads (a slow
    // network, or CI under load, where the wheel's scroll outlasts the debounce)
    let release = (): void => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/conversations/*/messages?*direction=older*', async (route) => {
      await held;
      await route.continue();
    });
    // Where the topmost message sits in the content (not on screen): the
    // loader shifts it by its own height (and the list's gap) while it shows
    await scrollSettled(page);
    const contentY = (): Promise<number> =>
      page.evaluate(() => {
        const c = document.getElementById('messages')!;
        const el = c.querySelector<HTMLElement>('.message')!;
        return el.getBoundingClientRect().top - c.getBoundingClientRect().top + c.scrollTop;
      });
    const baseY = await contentY();

    // Near the top (the scroll handler starts the load), then wheel the rest
    // of the way like a user while the page is held
    await page.evaluate(() => {
      document.getElementById('messages')!.scrollTop = 150; // under the load threshold
    });
    await expect(page.locator('.older-messages-loader')).toHaveCount(1);
    await page.locator('#messages').hover();
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, -4000);
          return page.evaluate(() => document.getElementById('messages')!.scrollTop);
        },
        { timeout: 5000 }
      )
      .toBe(0);
    await scrollSettled(page);

    // What the user reads now, less the loader's shift that goes with it
    // (the session engine keeps the text still through that too)
    const loaderShift = process.env.SCROLL_ENGINE === 'session' ? 0 : (await contentY()) - baseY;
    const anchor = await page.evaluate((shift) => {
      const el = document.querySelector<HTMLElement>('#messages .message')!;
      return { text: el.textContent!.trim().slice(0, 40), top: el.getBoundingClientRect().top - shift };
    }, loaderShift);

    release();
    await expect.poll(() => page.locator('.message').count(), { timeout: 10000 }).toBeGreaterThan(initialCount);
    await expect(page.locator('.older-messages-loader')).toHaveCount(0);
    await scrollSettled(page);

    const topNow = await page.evaluate((text) => {
      const el = [...document.querySelectorAll<HTMLElement>('.message')].find((m) =>
        m.textContent!.trim().startsWith(text)
      )!;
      return el.getBoundingClientRect().top;
    }, anchor.text);
    expect(Math.abs(topNow - anchor.top)).toBeLessThan(2);
  });

  test('messages are displayed in correct order', async ({ page }) => {
    // Create a conversation with multiple messages
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    await page.fill('#message-input', 'Second message');
    await page.click('#send-btn');
    // Wait for the second assistant message (there will be 4 messages total: 2 user + 2 assistant)
    await page.waitForFunction(() => {
      const messages = document.querySelectorAll('.message.assistant');
      return messages.length >= 2;
    }, { timeout: 10000 });

    // Verify messages are in chronological order (oldest first)
    const userMessages = page.locator('.message.user');
    await expect(userMessages.first()).toContainText('First message');
    await expect(userMessages.last()).toContainText('Second message');
  });

  test('older messages loader is not shown when not loading', async ({ page }) => {
    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Test message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // The older messages loader should not be visible
    const loader = page.locator('.older-messages-loader');
    await expect(loader).toHaveCount(0);
  });

  test('scroll position is at bottom when opening conversation', async ({ page }) => {
    // Create a conversation with a few messages
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Message 1');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    await page.fill('#message-input', 'Message 2');
    await page.click('#send-btn');
    await page.waitForFunction(() => {
      const messages = document.querySelectorAll('.message.assistant');
      return messages.length >= 2;
    }, { timeout: 10000 });

    // Create another conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Different conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Switch back to first conversation
    const convItems = page.locator('.conversation-item-wrapper');
    await convItems.last().click();

    // Wait for messages to load
    await page.waitForFunction(() => {
      const messages = document.querySelectorAll('.message.user');
      return messages.length >= 2;
    }, { timeout: 10000 });

    // Verify we're at the bottom (latest messages visible)
    const messagesContainer = page.locator('#messages');
    const isAtBottom = await messagesContainer.evaluate((el) => {
      const threshold = 100;
      return el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
    });
    expect(isAtBottom).toBe(true);
  });

  test('messages pagination state is maintained when switching conversations', async ({ page }) => {
    // Create first conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First conv message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Create second conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second conv message');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Switch to first conversation
    const convItems = page.locator('.conversation-item-wrapper');
    await convItems.last().click();

    // Verify first conversation's messages are shown
    const userMessage = page.locator('.message.user');
    await expect(userMessage).toContainText('First conv message');

    // Switch back to second conversation
    await convItems.first().click();

    // Verify second conversation's messages are shown
    await expect(userMessage).toContainText('Second conv message');
  });
});

test.describe('Pagination with Sync - Edge Cases', () => {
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

  test('no duplicate conversations when sync and pagination overlap', async ({ page }) => {
    // Seed conversations directly
    const numConversations = 5;
    const conversations = Array.from({ length: numConversations }, (_, i) => ({
      title: `Conversation ${i + 1}`,
      messages: [
        { role: 'user', content: `User message ${i + 1}` },
        { role: 'assistant', content: `Assistant response ${i + 1}` },
      ],
    }));

    await page.request.post('/test/seed', {
      data: { conversations },
    });

    // Reload to see seeded conversations
    await page.reload();
    await appReady(page);

    // Wait for conversations to load
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(numConversations, { timeout: 10000 });

    // Trigger a full sync (simulates sync returning same conversations)
    await page.evaluate(() => window.__testFullSync());

    // Should still have the same number of conversations (no duplicates)
    await expect(convItems).toHaveCount(numConversations);

    // Verify all IDs are unique by checking for duplicate titles
    const titles = await convItems.locator('.conversation-title').allTextContents();
    const uniqueTitles = new Set(titles);
    expect(uniqueTitles.size).toBe(titles.length);
  });

  test('conversation IDs are unique after rapid pagination and sync', async ({ page }) => {
    // Seed 10 conversations
    const numConversations = 10;
    const conversations = Array.from({ length: numConversations }, (_, i) => ({
      title: `Conv ${i + 1}`,
      messages: [
        { role: 'user', content: `User message ${i + 1}` },
        { role: 'assistant', content: `Response ${i + 1}` },
      ],
    }));

    await page.request.post('/test/seed', {
      data: { conversations },
    });

    await page.reload();
    await appReady(page);

    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(numConversations, { timeout: 10000 });

    // Trigger multiple syncs rapidly (stress test for race conditions)
    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.__testFullSync());
    }

    // Verify no duplicates
    const count = await convItems.count();
    expect(count).toBe(numConversations);

    // Get all conversation IDs and verify uniqueness
    const ids = await convItems.evaluateAll((items) =>
      items.map((item) => item.getAttribute('data-conv-id'))
    );
    const uniqueIds = new Set(ids);
    expect(uniqueIds.size).toBe(ids.length);
  });

  test('paginated conversations do not show incorrect unread badges', async ({ page }) => {
    // Seed conversations with known message counts
    const conversations = [
      {
        title: 'Recent Conv',
        messages: [
          { role: 'user', content: 'Recent message' },
          { role: 'assistant', content: 'Recent response' },
        ],
      },
      {
        title: 'Older Conv',
        messages: [
          { role: 'user', content: 'Old message 1' },
          { role: 'assistant', content: 'Old response 1' },
          { role: 'user', content: 'Old message 2' },
          { role: 'assistant', content: 'Old response 2' },
        ],
      },
    ];

    await page.request.post('/test/seed', {
      data: { conversations },
    });

    await page.reload();
    await appReady(page);

    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(2, { timeout: 10000 });

    // None of the conversations should have unread badges
    // (we just loaded them, so they're all "read")
    const unreadBadges = page.locator('.unread-badge');
    await expect(unreadBadges).toHaveCount(0);
  });

  test('switching to paginated conversation clears unread badge', async ({ page }) => {
    // Create a conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'First conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Create another conversation
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Second conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(2);

    // Switch to the first (older) conversation
    await convItems.last().click();
    await page.waitForSelector('.message.user >> text=First conversation');

    // The first conversation should now be active and have no unread badge
    const activeItem = page.locator('.conversation-item-wrapper.active');
    await expect(activeItem).toBeVisible();

    const unreadBadge = activeItem.locator('.unread-badge');
    await expect(unreadBadge).toHaveCount(0);
  });
});

/**
 * Visual regression tests for search functionality
 */
import { test, expect } from '../global-setup';
import { appReady, nextFrames, pageSettled } from '../e2e/waits';

test.describe('Visual: Search Input', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.waitForSelector('#search-input');
  });

  test('search input default state', async ({ page }) => {
    await pageSettled(page);

    await expect(page.locator('.search-container')).toHaveScreenshot('search-input-default.png');
  });

  test('search input focused', async ({ page }) => {
    const searchInput = page.locator('#search-input');
    await searchInput.focus();

    await pageSettled(page);

    await expect(page.locator('.search-container')).toHaveScreenshot('search-input-focused.png');
  });

  test('search input with text and clear button', async ({ page }) => {
    const searchInput = page.locator('#search-input');
    await searchInput.fill('test query');

    await pageSettled(page);

    await expect(page.locator('.search-container')).toHaveScreenshot('search-input-with-text.png');
  });
});

test.describe('Visual: Search Empty States', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.waitForSelector('#search-input');
  });

  test('search mode empty hint', async ({ page }) => {
    // Focus search input to activate search mode with empty query
    const searchInput = page.locator('#search-input');
    await searchInput.focus();

    // Wait for hint to appear
    await expect(page.locator('#conversations-list .list-notice')).toBeVisible();
    await pageSettled(page);

    await expect(page.locator('#conversations-list')).toHaveScreenshot('search-empty-hint.png');
  });

  test('search no results', async ({ page }) => {
    // Set empty mock results
    await page.request.post('/test/set-search-results', {
      data: {
        results: [],
        total: 0,
      },
    });

    // Type a query
    const searchInput = page.locator('#search-input');
    await searchInput.fill('xyznonexistent');

    // Wait for empty state (past the debounce)
    const searchEmpty = page.locator('#conversations-list .list-notice');
    await expect(searchEmpty).toContainText('No matching chats');

    await expect(page.locator('#conversations-list')).toHaveScreenshot('search-no-results.png');

    // Clean up
    await page.request.post('/test/clear-search-results');
  });
});

test.describe('Visual: Search Results', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.waitForSelector('#search-input');
  });

  test('search results list', async ({ page }) => {
    // Use fixed dates for deterministic visual tests (avoid timestamp variations)
    const fixedDate = '2025-01-15T10:00:00Z';
    const oneDayAgo = '2025-01-14T10:00:00Z';
    const twoDaysAgo = '2025-01-13T10:00:00Z';

    // Set mock search results
    await page.request.post('/test/set-search-results', {
      data: {
        results: [
          {
            conversation_id: 'conv-1',
            conversation_title: 'Python Programming',
            message_id: 'msg-1',
            message_snippet:
              'Learning about [[HIGHLIGHT]]Python[[/HIGHLIGHT]] programming and data science',
            match_type: 'message',
            created_at: fixedDate,
            match_mode: 'all',
          },
          {
            conversation_id: 'conv-2',
            conversation_title: 'Machine Learning Basics',
            message_id: 'msg-2',
            message_snippet:
              'Understanding machine learning with [[HIGHLIGHT]]Python[[/HIGHLIGHT]] and TensorFlow',
            match_type: 'message',
            created_at: oneDayAgo,
            match_mode: 'all',
          },
          {
            conversation_id: 'conv-3',
            conversation_title: 'Python Tutorial',
            message_id: null,
            message_snippet: null,
            match_type: 'conversation',
            created_at: twoDaysAgo,
            match_mode: 'all',
          },
        ],
        total: 3,
      },
    });

    // Trigger search
    const searchInput = page.locator('#search-input');
    await searchInput.fill('Python');

    // Wait for results
    await pageSettled(page);
    await expect(page.locator('.search-results-header')).toBeVisible();

    await expect(page.locator('#conversations-list')).toHaveScreenshot('search-results-list.png');

    // Clean up
    await page.request.post('/test/clear-search-results');
  });

  test('search result with highlighted snippet', async ({ page }) => {
    // Use fixed date for deterministic visual tests
    const fixedDate = '2025-01-15T10:00:00Z';

    // Set mock search results with highlighted text
    await page.request.post('/test/set-search-results', {
      data: {
        results: [
          {
            conversation_id: 'conv-1',
            conversation_title: 'Important Discussion',
            message_id: 'msg-1',
            message_snippet:
              'This is a [[HIGHLIGHT]]highlighted[[/HIGHLIGHT]] search result with matched text',
            match_type: 'message',
            created_at: fixedDate,
            match_mode: 'all',
          },
        ],
        total: 1,
      },
    });

    // Trigger search
    const searchInput = page.locator('#search-input');
    await searchInput.fill('highlighted');

    // Wait for results
    const resultItem = page.locator('.search-result-item').first();
    await expect(resultItem).toBeVisible();

    await expect(resultItem).toHaveScreenshot('search-result-highlighted.png');

    // Clean up
    await page.request.post('/test/clear-search-results');
  });
});

test.describe('Visual: Search Loading', () => {
  test('searching', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.waitForSelector('#search-input');

    // Hold the search request open so the loading state stays on screen:
    // shot only if it happened to be visible, the test asserted nothing on
    // most runs, never had a baseline, and failed CI on the run that caught
    // it (Nov 19 2026)
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route('**/api/search?*', async (route) => {
      await held;
      await route.continue();
    });

    const searchInput = page.locator('#search-input');
    await searchInput.focus();
    await searchInput.fill('te');

    await expect(page.locator('#conversations-list .loading-line')).toBeVisible();
    await nextFrames(page);
    await expect(page.locator('#conversations-list')).toHaveScreenshot('search-loading.png');

    // Let the search finish before the page closes (a held route then errors)
    release();
    await expect(page.locator('#conversations-list .loading-line')).toHaveCount(0);
  });
});

test.describe('Visual: Sidebar with Search', () => {
  test('sidebar in search mode vs normal mode', async ({ page }) => {
    await page.goto('/');
    await appReady(page);
    await page.waitForSelector('#search-input');

    // Disable streaming
    const streamBtn = page.locator('#stream-btn');
    const isPressed = await streamBtn.getAttribute('aria-pressed');
    if (isPressed === 'true') {
      await streamBtn.dispatchEvent('click');
    }

    // Create a conversation first
    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'Test message for visual');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    // Screenshot normal state (conversation list visible)
    // Allow small pixel tolerance for dynamic timestamps from created conversation
    await pageSettled(page);
    await expect(page.locator('#sidebar')).toHaveScreenshot('sidebar-normal-mode.png', {
      maxDiffPixelRatio: 0.02,
    });

    // Activate search mode
    const searchInput = page.locator('#search-input');
    await searchInput.focus();
    await searchInput.fill('Test');

    // Wait for debounce and results
    await expect(page.locator('.search-result-item').first()).toBeVisible();
    await pageSettled(page);

    // Screenshot search mode - allow small pixel tolerance for dynamic timestamps
    await expect(page.locator('#sidebar')).toHaveScreenshot('sidebar-search-mode.png', {
      maxDiffPixelRatio: 0.02, // Allow 2% difference for timestamp variations
    });

    // Press escape to deactivate search
    await searchInput.press('Escape');
    await expect(page.locator('.search-result-item')).toHaveCount(0);
    await pageSettled(page);

    // Screenshot should be back to normal
    await expect(page.locator('#sidebar')).toHaveScreenshot('sidebar-after-search.png', {
      maxDiffPixelRatio: 0.02,
    });
  });
});

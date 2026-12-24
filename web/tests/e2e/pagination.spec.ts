/**
 * E2E tests for pagination (conversations and messages): what needs a real
 * layout and scroll. When a page loads, what a late one does and the
 * indicator's states are unit tests (tests/unit/message-pagination.test.ts,
 * pagination-window.test.ts, tests/component/Sidebar.test.ts).
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady, nextFrames, scrollSettled } from './waits';

/** `count` short chats, straight into the database. */
async function seedChats(page: Page, count: number): Promise<void> {
  const conversations = Array.from({ length: count }, (_, i) => ({
    title: `Conversation ${i + 1}`,
    messages: [
      { role: 'user', content: `User message ${i + 1}` },
      { role: 'assistant', content: `Assistant response ${i + 1}` },
    ],
  }));
  const response = await page.request.post('/test/seed', { data: { conversations } });
  expect(response.ok()).toBeTruthy();
}

test.describe('Conversations Pagination', () => {
  test('a new chat leaves the list where it was scrolled', async ({ page }) => {
    await seedChats(page, 25); // enough to scroll
    await page.goto('/');
    await appReady(page);
    const streamBtn = page.locator('#stream-btn');
    if ((await streamBtn.getAttribute('aria-pressed')) === 'true') await streamBtn.dispatchEvent('click');

    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(25);
    const convList = page.locator('.conversations-list');
    await convList.evaluate((el) => {
      el.scrollTop = 100;
    });
    await nextFrames(page);
    expect(await convList.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);

    await page.click('#new-chat-btn');
    await page.fill('#message-input', 'New conversation');
    await page.click('#send-btn');
    await page.waitForSelector('.message.assistant', { timeout: 10000 });

    await expect(convItems).toHaveCount(26);
    expect(await convList.evaluate((el) => el.scrollTop)).toBeGreaterThan(0);
  });

  test('scrolling to the end shows loading dots, then the next page', async ({ page }) => {
    // The first page is 30
    const numConversations = 35;
    await seedChats(page, numConversations);

    // Hold the load-more request so the loading state is deterministically
    // observable. Without this the mock answered fast enough that the loader
    // was sometimes gone between "is it there?" and "does it have dots?".
    // The sync manager's full sync also delivers every conversation at boot
    // (no pagination) and would fill the list before the scroll - hold it too.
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

    await page.goto('/');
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

  test('repeated full syncs add no duplicates and no unread badges', async ({ page }) => {
    await seedChats(page, 10);
    await page.goto('/');
    await appReady(page);
    const convItems = page.locator('.conversation-item-wrapper');
    await expect(convItems).toHaveCount(10);

    for (let i = 0; i < 3; i++) {
      await page.evaluate(() => window.__testFullSync());
    }

    const ids = await convItems.evaluateAll((items) => items.map((item) => item.getAttribute('data-conv-id')));
    expect(ids).toHaveLength(10);
    expect(new Set(ids).size).toBe(10);
    await expect(page.locator('.unread-badge')).toHaveCount(0);
  });
});

test.describe('Messages Pagination', () => {
  test('loading an older page keeps the message being read in place', async ({ page }) => {
    const messages = Array.from({ length: 120 }, (_, i) => ({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `Seeded message ${i + 1}`,
    }));
    await page.request.post('/test/seed', { data: { conversations: [{ title: 'Long history', messages }] } });
    await page.goto('/');
    await appReady(page);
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
    await scrollSettled(page);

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

    // What the user reads now
    const anchor = await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('#messages .message')!;
      return { text: el.textContent!.trim().slice(0, 40), top: el.getBoundingClientRect().top };
    });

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
});

/**
 * The chat list kept on the device (Nov 30 2026): a repeat open draws the
 * last list before the server's arrives; after logout nothing is drawn.
 *
 * E2E bypasses auth (no real JWT), so each test plants an unexpired token
 * for the local user, as a signed-in device would hold.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { appReady } from './waits';

const LIST_DELAY_MS = 2500;
const CACHE_KEY = 'ai-chatbot-conversation-list-v1';

async function seedChats(page: Page, titles: string[]): Promise<void> {
  for (const title of titles) {
    const created = await page.request.post('/api/conversations', { data: {} });
    const { id } = (await created.json()) as { id: string };
    await page.request.patch(`/api/conversations/${id}`, { data: { title } });
  }
}

/** Sign this device in with a JWT for the local user (payload only matters). */
async function plantToken(page: Page): Promise<void> {
  const me = (await (await page.request.get('/auth/me')).json()) as { user: { id: string } };
  await page.evaluate((sub) => {
    const b64 = (s: string) => btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const token = `${b64('{"alg":"HS256"}')}.${b64(JSON.stringify({ sub, exp: Date.now() / 1000 + 3600 }))}.e2e`;
    const raw = localStorage.getItem('ai-chatbot-storage');
    const persisted = raw ? (JSON.parse(raw) as { state: Record<string, unknown> }) : { state: {} };
    persisted.state.token = token;
    localStorage.setItem('ai-chatbot-storage', JSON.stringify(persisted));
  }, me.user.id);
}

/** Hold the chat-list request so the device copy is all there is to see. */
async function delayList(page: Page): Promise<void> {
  await page.route(/\/api\/conversations(\?|$)/, async (route) => {
    if (route.request().method() !== 'GET') return route.continue();
    await new Promise((resolve) => setTimeout(resolve, LIST_DELAY_MS));
    await route.continue();
  });
}

async function openDrawerIfMobile(page: Page): Promise<void> {
  if ((page.viewportSize()?.width ?? 1024) < 768) {
    await page.click('#menu-btn');
    await expect(page.locator('#sidebar')).toHaveClass(/open/);
  }
}

for (const viewport of [
  { name: 'desktop', size: { width: 1280, height: 800 } },
  { name: 'mobile', size: { width: 375, height: 812 } },
]) {
  test.describe(`Chat list from the device (${viewport.name})`, () => {
    test.use({ viewport: viewport.size });

    test.beforeEach(async ({ page }) => {
      await page.goto('/');
      await appReady(page);
      await seedChats(page, ['Cached alpha', 'Cached beta']);
      await plantToken(page);
      // A full load keeps the list on the device (the writer saves at once)
      await page.reload();
      await appReady(page);
      await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), CACHE_KEY)).not.toBeNull();
    });

    test('a repeat open draws the last list before the server answers', async ({ page }) => {
      await delayList(page);
      const started = Date.now();
      await page.reload();
      await openDrawerIfMobile(page);
      await expect(page.locator('.conversation-item-wrapper', { hasText: 'Cached alpha' })).toBeVisible({
        timeout: LIST_DELAY_MS - 500,
      });
      expect(Date.now() - started).toBeLessThan(LIST_DELAY_MS);
      // The server's list then replaces it, same chats
      await appReady(page);
      await expect(page.locator('.conversation-item-wrapper', { hasText: 'Cached beta' })).toBeVisible();
    });

    test('after logout nothing is drawn from the device', async ({ page }) => {
      await page.evaluate(() => document.getElementById('logout-btn')?.click());
      await page.locator('.modal-container:not(.modal-hidden) .modal-confirm').click();
      await expect.poll(() => page.evaluate((k) => localStorage.getItem(k), CACHE_KEY)).toBeNull();
      await delayList(page);
      // A device copy is drawn before the sign-in check, so it would be on
      // screen by the time the (held) list request goes out
      const listRequested = page.waitForRequest(
        (r) => r.method() === 'GET' && /\/api\/conversations(\?|$)/.test(r.url())
      );
      await page.reload();
      await listRequested;
      await openDrawerIfMobile(page);
      await expect(page.locator('.conversation-item-wrapper', { hasText: 'Cached alpha' })).toHaveCount(0);
    });
  });
}

/**
 * The scroll session (components/scroll-session): the message list stays where
 * the reader left it, or at the end, whatever changes around it.
 */
import type { Page } from '@playwright/test';
import { test, expect } from '../global-setup';
import { wheelMessages } from './gestures';
import { appReady, nextFrames, openSidebar, scrollSettled } from './waits';

const messages = Array.from({ length: 30 }, (_, i) => ({
  role: i % 2 ? 'assistant' : 'user',
  content: `Message ${i + 1} ` + 'lorem ipsum '.repeat(30),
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

const topOf = (page: Page, text: string): Promise<number> =>
  page
    .locator('#messages > .message', { hasText: text })
    .first()
    .evaluate((el) => el.getBoundingClientRect().top);

const fromEnd = (page: Page): Promise<number> =>
  page.locator('#messages').evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);

/** Make a message taller, as an image or a diagram that loads late does. */
async function grow(page: Page, text: string, px: number): Promise<void> {
  await page
    .locator('#messages > .message', { hasText: text })
    .first()
    .evaluate((el, height) => {
      const block = document.createElement('div');
      block.style.height = `${height}px`;
      el.querySelector('.message-content')!.prepend(block);
    }, px);
  await nextFrames(page, 3);
}

/** Wheel up from the end. mouse.wheel returns before the list moves, and on a
 * slow WebKit runner scrollSettled then saw it still at the end (Jan 2 2027). */
async function scrollUp(page: Page, by: number): Promise<void> {
  await wheelMessages(page, -by);
  await expect.poll(() => fromEnd(page)).toBeGreaterThan(by / 2);
  await scrollSettled(page);
}

for (const [name, viewport] of [
  ['desktop', { width: 1280, height: 800 }],
  ['phone', { width: 390, height: 664 }],
] as const) {
  test.describe(`Scroll session (${name})`, () => {
    test.use({ viewport });

    test('follows the end through late content and a smaller window, until the user scrolls up', async ({ page }) => {
      await openLongChat(page);
      expect(await fromEnd(page)).toBeLessThan(2);
      await grow(page, 'Message 29', 500);
      expect(await fromEnd(page)).toBeLessThan(2);
      await page.setViewportSize({ width: viewport.width, height: viewport.height - 260 });
      await nextFrames(page, 3);
      expect(await fromEnd(page)).toBeLessThan(2);

      await scrollUp(page, 700);
      const before = await page.locator('#messages').evaluate((el) => el.scrollTop);
      await grow(page, 'Message 30', 400);
      expect(await page.locator('#messages').evaluate((el) => el.scrollTop)).toBe(before);
    });

    test('keeps the text being read still while something above it grows', async ({ page }) => {
      await openLongChat(page);
      await scrollUp(page, 1200);
      const seen = await page.evaluate(() => {
        const list = document.getElementById('messages')!.getBoundingClientRect();
        const el = [...document.querySelectorAll<HTMLElement>('#messages > .message')].find(
          (m) => m.getBoundingClientRect().bottom > list.top + 200
        )!;
        return /Message \d+ /.exec(el.textContent!)![0];
      });
      const before = await topOf(page, seen);
      await grow(page, 'Message 3 ', 600);
      expect(Math.abs((await topOf(page, seen)) - before)).toBeLessThan(2);
    });

    test('a sent message stays under the bar, also when the window changes', async ({ page }) => {
      await openLongChat(page);
      await page.fill('#message-input', 'New question');
      await page.click('#send-btn');
      await expect(page.locator('.message.assistant').last()).not.toHaveClass(/streaming/, { timeout: 15000 });
      await scrollSettled(page);
      const held = await topOf(page, 'New question');
      const inset = await page
        .locator('#messages')
        .evaluate((el) => el.getBoundingClientRect().top + parseFloat(getComputedStyle(el).scrollPaddingTop));
      expect(Math.abs(held - inset)).toBeLessThan(2);

      await page.setViewportSize({ width: viewport.width, height: viewport.height - 260 });
      await nextFrames(page, 3);
      expect(Math.abs((await topOf(page, 'New question')) - held)).toBeLessThan(2);
      await page.setViewportSize(viewport);
      await nextFrames(page, 3);
      expect(Math.abs((await topOf(page, 'New question')) - held)).toBeLessThan(2);
    });

    test("opening a section of the planner's day leaves it where it was tapped", async ({ page }) => {
      await page.setViewportSize({ width: viewport.width, height: 667 });
      await page.request.post('/test/set-planner-dashboard', {
        data: {
          dashboard: {
            days: [
              { date: '2024-12-25', day_name: 'Today', events: [], tasks: [] },
              { date: '2024-12-26', day_name: 'Tomorrow', events: [], tasks: [] },
            ],
            overdue_tasks: [],
            todoist_connected: true,
            calendar_connected: true,
            garmin_connected: true,
            weather_connected: false,
            health_summary: {
              training_readiness: { score: 100, level: 'PRIME' },
              sleep: { duration_hours: 7.9, quality: 'EXCELLENT' },
              resting_hr: 49,
              body_battery: 46,
              stress_avg: 34,
              steps_today: 3705,
              recent_activities: [],
            },
            server_time: '2024-12-25T08:00:00',
          },
        },
      });
      await page.goto('/#/planner');
      const health = page.locator('.dashboard-health > summary');
      const top = (): Promise<number> => health.evaluate((el) => el.getBoundingClientRect().top);
      await expect(health).toBeVisible();
      await scrollSettled(page);
      const before = await top();
      await health.click();
      await expect(page.locator('.dashboard-health')).toHaveAttribute('open', '');
      await nextFrames(page, 3);
      expect(Math.abs((await top()) - before)).toBeLessThan(2);
    });

    test('a chat switched to is at its end from its first frame', async ({ page }) => {
      const other = messages.map((m) => ({ ...m, content: m.content.replace('Message', 'Other') }));
      const seeded = await page.request.post('/test/seed', { data: { conversations: [{ title: 'Other', messages: other }] } });
      expect(seeded.ok()).toBeTruthy();
      await openLongChat(page);
      // Where the list is when the new history goes in, before anything paints
      await page.evaluate(() => {
        const list = document.getElementById('messages')!;
        const w = window as unknown as { fromEndAtRender?: number };
        const observer = new MutationObserver(() => {
          if (!list.querySelector(':scope > .message')?.textContent?.includes('Other')) return;
          w.fromEndAtRender = list.scrollHeight - list.clientHeight - list.scrollTop;
          observer.disconnect();
        });
        observer.observe(list, { childList: true });
      });
      if (await page.locator('#menu-btn').isVisible()) await openSidebar(page);
      await page.locator('.conversation-item-wrapper', { hasText: 'Other' }).click();
      await expect(page.locator('.message', { hasText: 'Other 30' })).toBeVisible();
      const fromEndAtRender = await page.evaluate(
        () => (window as unknown as { fromEndAtRender?: number }).fromEndAtRender
      );
      expect(fromEndAtRender).toBeLessThan(2);
    });

    test('a scroll up right as a chat opens is not undone by the opening', async ({ page }) => {
      const other = messages.map((m) => ({ ...m, content: m.content.replace('Message', 'Other') }));
      const seeded = await page.request.post('/test/seed', { data: { conversations: [{ title: 'Other', messages: other }] } });
      expect(seeded.ok()).toBeTruthy();
      await openLongChat(page);
      // The user scrolls up the moment the history is in, before the opening's
      // follow-up scroll (two frames later) has run
      await page.evaluate(() => {
        const list = document.getElementById('messages')!;
        const observer = new MutationObserver(() => {
          if (!list.querySelector(':scope > .message')?.textContent?.includes('Other')) return;
          observer.disconnect();
          list.dispatchEvent(new WheelEvent('wheel', { deltaY: -400, bubbles: true }));
          list.scrollTo({ top: 0, behavior: 'instant' });
        });
        observer.observe(list, { childList: true });
      });
      if (await page.locator('#menu-btn').isVisible()) await openSidebar(page);
      await page.locator('.conversation-item-wrapper', { hasText: 'Other' }).click();
      await expect(page.locator('.message', { hasText: 'Other 30' })).toBeAttached();
      await nextFrames(page, 6);
      expect(await page.locator('#messages').evaluate((el) => el.scrollTop)).toBeLessThan(50);
    });
  });
}

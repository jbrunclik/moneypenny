/**
 * The scroll-to-bottom button: one tap lands at the bottom.
 *
 * It used to stop at the height seen on its last animation frame, so content
 * landing at the end (a diagram rendering, the actions row, an image) left the
 * list short and the button still showing - "needs multiple taps".
 */
import { test, expect } from '../global-setup';
import { wheelMessages } from './gestures';
import { scrollSettled } from './waits';

test.use({ viewport: { width: 390, height: 664 }, hasTouch: true });

test('one tap reaches the bottom even when content grows during the scroll', async ({ page, request }) => {
  const messages = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `Message ${i + 1} ` + 'lorem ipsum '.repeat(30),
  }));
  await request.post('/test/seed', { data: { conversations: [{ title: 'Long', messages }] } });
  await page.goto('/');
  await page.click('#menu-btn');
  await page.locator('.conversation-item-wrapper', { hasText: 'Long' }).click();
  await expect(page.locator('#messages .message').last()).toBeVisible();
  await scrollSettled(page);
  await wheelMessages(page, -3000);
  await expect(page.locator('.scroll-to-bottom')).toBeVisible();

  await page.locator('.scroll-to-bottom').tap();
  // Late content at the end, as the animation finishes
  await page.waitForTimeout(250); // the late content lands as the scroll animation finishes - the timing under test
  await page.evaluate(() => {
    const last = [...document.querySelectorAll<HTMLElement>('#messages .message')].pop()!;
    const block = document.createElement('div');
    block.style.height = '400px';
    last.querySelector('.message-content')!.appendChild(block);
  });
  await expect.poll(() => page.evaluate(() => { const c = document.getElementById('messages')!; return c.scrollHeight - c.scrollTop - c.clientHeight; }), { timeout: 5000 }).toBeLessThan(2);

  const distance = await page.evaluate(() => {
    const c = document.getElementById('messages')!;
    return c.scrollHeight - c.scrollTop - c.clientHeight;
  });
  expect(distance).toBeLessThan(2);
  await expect(page.locator('.scroll-to-bottom')).toBeHidden();
});

test('a tap while the list still coasts from a flick reaches the bottom', async ({ page, request }) => {
  const messages = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `Message ${i + 1} ` + 'lorem ipsum '.repeat(30),
  }));
  await request.post('/test/seed', { data: { conversations: [{ title: 'Long', messages }] } });
  await page.goto('/');
  await page.click('#menu-btn');
  await page.locator('.conversation-item-wrapper', { hasText: 'Long' }).click();
  await expect(page.locator('#messages .message').last()).toBeVisible();
  await scrollSettled(page);
  await wheelMessages(page, -3000);
  await expect(page.locator('.scroll-to-bottom')).toBeVisible();

  // iOS momentum: the list keeps moving up on its own (no touch events -
  // the finger already left it) while the button is tapped
  await page.evaluate(() => {
    const c = document.getElementById('messages')!;
    const until = performance.now() + 150;
    const coast = (): void => {
      c.scrollTop -= 15;
      if (performance.now() < until) requestAnimationFrame(coast);
    };
    requestAnimationFrame(coast);
  });
  await page.locator('.scroll-to-bottom').tap();
  await expect.poll(() => page.evaluate(() => { const c = document.getElementById('messages')!; return c.scrollHeight - c.scrollTop - c.clientHeight; }), { timeout: 5000 }).toBeLessThan(2);

  const distance = await page.evaluate(() => {
    const c = document.getElementById('messages')!;
    return c.scrollHeight - c.scrollTop - c.clientHeight;
  });
  expect(distance).toBeLessThan(2);
  await expect(page.locator('.scroll-to-bottom')).toBeHidden();
});

test('the button appears when content grows below without a scroll', async ({ page, request }) => {
  test.skip(process.env.SCROLL_ENGINE === 'session', 'the session engine follows late content at the end');
  const messages = Array.from({ length: 20 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `Message ${i + 1} ` + 'lorem ipsum '.repeat(30),
  }));
  await request.post('/test/seed', { data: { conversations: [{ title: 'Long', messages }] } });
  await page.goto('/');
  await page.click('#menu-btn');
  await page.locator('.conversation-item-wrapper', { hasText: 'Long' }).click();
  await expect(page.locator('#messages .message').last()).toBeVisible();
  await scrollSettled(page);
  await expect(page.locator('.scroll-to-bottom')).toBeHidden();

  // A reply's late content (a diagram, the actions row) lands below: the
  // distance to the bottom grows but nothing scrolls
  await page.evaluate(() => {
    const last = [...document.querySelectorAll<HTMLElement>('#messages .message')].pop()!;
    const block = document.createElement('div');
    block.style.height = '600px';
    last.querySelector('.message-content')!.appendChild(block);
  });

  await expect(page.locator('.scroll-to-bottom')).toBeVisible({ timeout: 2000 });
});

test('the button does not blink just above the bottom threshold', async ({ page, request }) => {
  // Oct 11 2026 (iPhone): the button blinked at frame rate. It is an in-flow
  // sibling of the list (sticky, margin-top -52px), so showing it changed the
  // list's height by ~16px; parked 200-216px from the bottom, showing it put
  // the list "at the bottom", hiding it put it back above - every frame.
  const messages = Array.from({ length: 40 }, (_, i) => ({
    role: i % 2 ? 'assistant' : 'user',
    content: `Message ${i + 1} ` + 'lorem ipsum '.repeat(30),
  }));
  await request.post('/test/seed', { data: { conversations: [{ title: 'Long', messages }] } });
  await page.goto('/');
  await page.click('#menu-btn');
  await page.locator('.conversation-item-wrapper', { hasText: 'Long' }).click();
  await expect(page.locator('#messages .message').last()).toBeVisible();
  await scrollSettled(page);
  await expect(page.locator('.scroll-to-bottom')).toBeHidden();

  const toggles = await page.evaluate(async () => {
    const list = document.getElementById('messages')!;
    const button = document.querySelector('.scroll-to-bottom')!;
    // 205px above the bottom as measured with the button hidden
    list.scrollTop = list.scrollHeight - list.clientHeight - 205;
    await new Promise((r) => setTimeout(r, 300));
    let count = 0;
    const observer = new MutationObserver(() => count++);
    observer.observe(button, { attributes: true, attributeFilter: ['class'] });
    await new Promise((r) => setTimeout(r, 1000));
    observer.disconnect();
    return count;
  });
  expect(toggles).toBeLessThanOrEqual(1);
});
